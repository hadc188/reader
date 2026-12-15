CREATE TABLE webdav_usage (
    bucket TEXT NOT NULL,
    day TEXT NOT NULL,
    category TEXT NOT NULL,
    requests INTEGER NOT NULL,
    failures INTEGER NOT NULL,
    retries INTEGER NOT NULL,
    submitted_bytes INTEGER NOT NULL,
    received_bytes INTEGER NOT NULL,
    uncertain INTEGER NOT NULL,
    PRIMARY KEY (bucket, day, category)
) WITHOUT ROWID;
