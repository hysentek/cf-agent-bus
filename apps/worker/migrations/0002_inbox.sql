-- 0002_inbox.sql — inbound email capture for agent testing (Email Routing -> Worker)
CREATE TABLE IF NOT EXISTS inbox_emails (
  email_id     TEXT PRIMARY KEY,
  message_id   TEXT,
  from_addr    TEXT NOT NULL DEFAULT '',
  from_name    TEXT NOT NULL DEFAULT '',
  to_addr      TEXT NOT NULL DEFAULT '',
  envelope_to  TEXT NOT NULL DEFAULT '',
  subject      TEXT NOT NULL DEFAULT '',
  text_body    TEXT NOT NULL DEFAULT '',
  html_body    TEXT NOT NULL DEFAULT '',
  headers      TEXT NOT NULL DEFAULT '[]',
  size_bytes   INTEGER NOT NULL DEFAULT 0,
  raw_preview  TEXT NOT NULL DEFAULT '',
  received_at  TEXT NOT NULL,
  read_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_inbox_to ON inbox_emails(to_addr, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_inbox_received ON inbox_emails(received_at DESC);
