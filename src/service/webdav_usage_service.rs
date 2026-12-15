use chrono::Local;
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
    pub fn new(pool: SqlitePool) -> Self {
        let (tx, mut rx) = mpsc::channel(512);
        tokio::spawn(async move {
            while let Some(event) = rx.recv().await {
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
        std::fs::remove_file(path).unwrap();
    }
}
