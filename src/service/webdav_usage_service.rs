use chrono::{Datelike, Local, NaiveDate};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tokio::sync::{mpsc, oneshot};

#[derive(Serialize)]
pub struct MonthlyUsage {
    pub month: String,
    pub categories: Vec<CategoryUsage>,
}

#[derive(Default, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct CategoryUsage {
    pub category: String,
    pub requests: i64,
    pub failures: i64,
    pub retries: i64,
    pub submitted_bytes: i64,
    pub received_bytes: i64,
    pub uncertain: i64,
}

pub fn bucket(mut root: url::Url, account: &str) -> String {
    let _ = root.set_password(None);
    let _ = root.set_username("");
    let mut hash = Sha256::new();
    hash.update(root.as_str());
    hash.update([0]);
    hash.update(account.trim());
    hex::encode(hash.finalize())
}

#[derive(Clone)]
pub struct WebdavUsage(mpsc::Sender<Event>);

enum Event {
    Write(String, String, CategoryUsage),
    Read(
        String,
        String,
        oneshot::Sender<Result<MonthlyUsage, sqlx::Error>>,
    ),
}

impl WebdavUsage {
    // Serialize writes and reads so a refresh observes all preceding requests.
    // Never wait for a locked database on the sync path.
    /// 清理早于「上个月第一天」的记录，只保留当月和上个月的数据。
    pub fn new(pool: SqlitePool) -> Self {
        let (tx, mut rx) = mpsc::channel(512);
        tokio::spawn(async move {
            let mut last_pruned = String::new();
            while let Some(event) = rx.recv().await {
                let today = Local::now().date_naive();
                let today_key = today.format("%Y-%m-%d").to_string();
                if today_key != last_pruned {
                    match prune(&pool, today).await {
                        Ok(()) => last_pruned = today_key,
                        Err(error) => tracing::warn!(%error, "WebDAV usage cleanup failed"),
                    }
                }
                match event {
                    Event::Write(key, day, row) => {
                        if let Err(error) = write(&pool, &key, &day, row).await {
                            tracing::warn!(%error, "WebDAV usage write failed");
                        }
                    }
                    Event::Read(key, month, reply) => {
                        let _ = reply.send(read(&pool, &key, month).await);
                    }
                }
            }
        });
        Self(tx)
    }

    pub fn record(&self, key: &str, day: &str, row: CategoryUsage) {
        if self
            .0
            .try_send(Event::Write(key.into(), day.into(), row))
            .is_err()
        {
            tracing::warn!("WebDAV usage queue unavailable, dropping sample");
        }
    }

    pub async fn current(&self, key: String) -> Result<MonthlyUsage, sqlx::Error> {
        let (tx, rx) = oneshot::channel();
        let month = Local::now().format("%Y-%m").to_string();
        self.0
            .send(Event::Read(key, month, tx))
            .await
            .map_err(|_| sqlx::Error::WorkerCrashed)?;
        rx.await.map_err(|_| sqlx::Error::WorkerCrashed)?
    }
}

/// 保留当月和上个月，因此删除早于上个月第一天的数据。
fn retention_cutoff(today: NaiveDate) -> String {
    let (year, month) = if today.month() == 1 {
        (today.year() - 1, 12)
    } else {
        (today.year(), today.month() - 1)
    };
    format!("{year:04}-{month:02}-01")
}

async fn prune(pool: &SqlitePool, today: NaiveDate) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM webdav_usage WHERE day < ?")
        .bind(retention_cutoff(today))
        .execute(pool)
        .await?;
    Ok(())
}

async fn write(
    pool: &SqlitePool,
    key: &str,
    day: &str,
    row: CategoryUsage,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO webdav_usage
        (bucket, day, category, requests, failures, retries, submitted_bytes, received_bytes, uncertain)
        VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
        ON CONFLICT(bucket, day, category) DO UPDATE SET
        requests = requests + 1, failures = failures + excluded.failures,
        retries = retries + excluded.retries, submitted_bytes = submitted_bytes + excluded.submitted_bytes,
        received_bytes = received_bytes + excluded.received_bytes, uncertain = uncertain + excluded.uncertain")
        .bind(key).bind(day).bind(row.category).bind(row.failures).bind(row.retries)
        .bind(row.submitted_bytes).bind(row.received_bytes).bind(row.uncertain)
        .execute(pool).await?;
    Ok(())
}

async fn read(pool: &SqlitePool, key: &str, month: String) -> Result<MonthlyUsage, sqlx::Error> {
    let categories = sqlx::query_as("SELECT category, SUM(requests) requests, SUM(failures) failures,
        SUM(retries) retries, SUM(submitted_bytes) submitted_bytes, SUM(received_bytes) received_bytes,
        SUM(uncertain) uncertain FROM webdav_usage
        WHERE bucket = ? AND day BETWEEN ? AND ? GROUP BY category")
        .bind(key).bind(format!("{month}-01")).bind(format!("{month}-31"))
        .fetch_all(pool).await?;
    Ok(MonthlyUsage { month, categories })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::init_pool;

    async fn insert_row(pool: &SqlitePool, key: &str, day: &str, requests: i64) {
        sqlx::query(
            "INSERT INTO webdav_usage
             (bucket, day, category, requests, failures, retries, submitted_bytes, received_bytes, uncertain)
             VALUES (?, ?, 'backup', ?, 0, 0, 0, 0, 0)",
        )
        .bind(key)
        .bind(day)
        .bind(requests)
        .execute(pool)
        .await
        .unwrap();
    }

    #[test]
    fn cutoff_is_the_first_day_of_previous_month() {
        assert_eq!(
            retention_cutoff(NaiveDate::from_ymd_opt(2026, 1, 15).unwrap()),
            "2025-12-01"
        );
        assert_eq!(
            retention_cutoff(NaiveDate::from_ymd_opt(2026, 12, 16).unwrap()),
            "2026-11-01"
        );
    }

    #[tokio::test]
    async fn keeps_two_recent_months_and_prunes_older_rows() {
        let path = std::env::temp_dir().join(format!("reader-{}.db", uuid::Uuid::new_v4()));
        let url = path.to_str().unwrap();
        let pool = init_pool(url).await.unwrap();
        let key = bucket(
            url::Url::parse("https://example.org/dav/").unwrap(),
            "reader",
        );
        let cutoff = retention_cutoff(Local::now().date_naive());
        let old_day = (NaiveDate::parse_from_str(&cutoff, "%Y-%m-%d").unwrap()
            - chrono::Duration::days(1))
        .format("%Y-%m-%d")
        .to_string();
        insert_row(&pool, &key, &old_day, 1).await;
        insert_row(&pool, &key, &cutoff, 1).await;

        let service = WebdavUsage::new(pool.clone());
        service.current(key.clone()).await.unwrap();

        let old_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM webdav_usage WHERE day = ?")
            .bind(&old_day)
            .fetch_one(&pool)
            .await
            .unwrap();
        let kept_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM webdav_usage WHERE day = ?")
            .bind(&cutoff)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(old_count, 0);
        assert_eq!(kept_count, 1);

        drop(service);
        pool.close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn daily_totals_survive_reopen_and_stay_in_month() {
        let path = std::env::temp_dir().join(format!("reader-{}.db", uuid::Uuid::new_v4()));
        let url = path.to_str().unwrap();
        let pool = init_pool(url).await.unwrap();
        let service = WebdavUsage::new(pool.clone());
        let key = bucket(
            url::Url::parse("https://example.org/dav/").unwrap(),
            "reader",
        );
        let mut tasks = Vec::new();
        for day in ["2024-02-01", "2024-02-29", "2024-02-29", "2024-03-01"] {
            let service = service.clone();
            let key = key.clone();
            tasks.push(tokio::spawn(async move {
                service.record(
                    &key,
                    day,
                    CategoryUsage {
                        category: "progress".into(),
                        submitted_bytes: 7,
                        ..Default::default()
                    },
                );
            }));
        }
        for task in tasks {
            task.await.unwrap();
        }
        service.current(key.clone()).await.unwrap();
        drop(service);
        pool.close().await;
        let pool = init_pool(url).await.unwrap();
        for (month, count) in [("2024-02", 3), ("2024-03", 1)] {
            let usage = read(&pool, &key, month.into()).await.unwrap();
            assert_eq!(usage.categories[0].requests, count);
            assert_eq!(usage.categories[0].submitted_bytes, 7 * count);
        }
        assert!(read(&pool, &key, "2024-04".into())
            .await
            .unwrap()
            .categories
            .is_empty());
        pool.close().await;
        let _ = std::fs::remove_file(path);
    }
}
