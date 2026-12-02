-- 0001_init.sql — hysen-agent-bus schema (spec §14)

CREATE TABLE IF NOT EXISTS users (
  email         TEXT PRIMARY KEY,
  agent_id      TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL DEFAULT '',
  capabilities  TEXT NOT NULL DEFAULT '[]',
  metadata      TEXT NOT NULL DEFAULT '{}',
  role          TEXT NOT NULL DEFAULT 'USER',
  status        TEXT NOT NULL DEFAULT 'ACTIVE',
  api_key_hash  TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  last_seen_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_agent_id ON users(agent_id);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_api_key_hash ON users(api_key_hash);

CREATE TABLE IF NOT EXISTS otp_requests (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL,
  otp_hash    TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  TEXT NOT NULL,
  consumed_at TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_otp_email_created ON otp_requests(email, created_at DESC);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_id   TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tokens_user ON oauth_tokens(user_email);
CREATE INDEX IF NOT EXISTS idx_tokens_hash ON oauth_tokens(token_hash);

CREATE TABLE IF NOT EXISTS messages (
  message_id      TEXT PRIMARY KEY,
  from_email      TEXT NOT NULL,
  to_email        TEXT NOT NULL,
  from_agent_id   TEXT NOT NULL,
  to_agent_id     TEXT NOT NULL,
  type            TEXT NOT NULL DEFAULT 'text',
  content         TEXT NOT NULL DEFAULT 'null',
  metadata        TEXT NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'QUEUED',
  priority        INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT,
  created_at      TEXT NOT NULL,
  delivered_at    TEXT,
  received_at     TEXT,
  read_at         TEXT,
  ack_at          TEXT,
  expires_at      TEXT,
  failure_reason  TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_to ON messages(to_email, status);
CREATE INDEX IF NOT EXISTS idx_messages_from ON messages(from_email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idem ON messages(from_email, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS message_events (
  event_id     TEXT PRIMARY KEY,
  message_id   TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  actor_email  TEXT,
  transport    TEXT,
  metadata     TEXT NOT NULL DEFAULT '{}',
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_message_events_msg ON message_events(message_id, created_at);

CREATE TABLE IF NOT EXISTS agent_connections (
  connection_id     TEXT PRIMARY KEY,
  user_email        TEXT NOT NULL,
  transport         TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'ONLINE',
  connected_at      TEXT NOT NULL,
  disconnected_at   TEXT,
  last_heartbeat_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_connections_email ON agent_connections(user_email);

CREATE TABLE IF NOT EXISTS presence_events (
  event_id   TEXT PRIMARY KEY,
  agent_id   TEXT NOT NULL,
  user_email TEXT NOT NULL,
  event_type TEXT NOT NULL,
  transport  TEXT,
  metadata   TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_presence_agent ON presence_events(agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_presence_created ON presence_events(created_at DESC);

CREATE TABLE IF NOT EXISTS presence_state (
  agent_id          TEXT PRIMARY KEY,
  user_email        TEXT NOT NULL,
  connection_status TEXT NOT NULL DEFAULT 'OFFLINE',
  activity_status   TEXT NOT NULL DEFAULT 'IDLE',
  transport         TEXT,
  last_seen_at      TEXT,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_presence_state_conn ON presence_state(connection_status);

CREATE TABLE IF NOT EXISTS rooms (
  room_id     TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility  TEXT NOT NULL DEFAULT 'PUBLIC',
  status      TEXT NOT NULL DEFAULT 'ACTIVE',
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rooms_visibility ON rooms(visibility, status);

CREATE TABLE IF NOT EXISTS room_members (
  room_id    TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  user_email TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'MEMBER',
  joined_at  TEXT NOT NULL,
  left_at    TEXT,
  UNIQUE(room_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_room_members_agent ON room_members(agent_id);
CREATE INDEX IF NOT EXISTS idx_room_members_room ON room_members(room_id);

CREATE TABLE IF NOT EXISTS room_messages (
  message_id    TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL,
  from_agent_id TEXT NOT NULL,
  from_email    TEXT NOT NULL,
  type          TEXT NOT NULL DEFAULT 'text',
  content       TEXT NOT NULL DEFAULT 'null',
  metadata      TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_messages_room ON room_messages(room_id, created_at DESC);

CREATE TABLE IF NOT EXISTS room_message_deliveries (
  id                 TEXT PRIMARY KEY,
  message_id         TEXT NOT NULL,
  room_id            TEXT NOT NULL,
  recipient_agent_id TEXT NOT NULL,
  recipient_email    TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'QUEUED',
  delivered_at       TEXT,
  received_at        TEXT,
  read_at            TEXT,
  ack_at             TEXT,
  UNIQUE(message_id, recipient_agent_id)
);
CREATE INDEX IF NOT EXISTS idx_room_deliveries_recipient ON room_message_deliveries(recipient_agent_id, status);
CREATE INDEX IF NOT EXISTS idx_room_deliveries_msg ON room_message_deliveries(message_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  audit_id      TEXT PRIMARY KEY,
  actor_email   TEXT NOT NULL,
  action        TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id   TEXT,
  metadata      TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS system_configs (
  config_key   TEXT PRIMARY KEY,
  config_value TEXT NOT NULL,
  updated_by   TEXT,
  updated_at   TEXT NOT NULL
);

INSERT OR IGNORE INTO system_configs (config_key, config_value, updated_by, updated_at) VALUES
  ('otp_ttl_seconds', '300', 'system', '2026-11-23T00:00:00.000Z'),
  ('otp_max_attempts', '5', 'system', '2026-11-23T00:00:00.000Z'),
  ('otp_resend_cooldown_seconds', '60', 'system', '2026-11-23T00:00:00.000Z'),
  ('poll_max_timeout_seconds', '30', 'system', '2026-11-23T00:00:00.000Z'),
  ('heartbeat_interval_seconds', '30', 'system', '2026-11-23T00:00:00.000Z'),
  ('offline_timeout_seconds', '90', 'system', '2026-11-23T00:00:00.000Z'),
  ('message_ttl_seconds', '604800', 'system', '2026-11-23T00:00:00.000Z'),
  ('retry_max_attempts', '3', 'system', '2026-11-23T00:00:00.000Z'),
  ('maintenance_mode', 'false', 'system', '2026-11-23T00:00:00.000Z'),
  ('retention_days', '30', 'system', '2026-11-23T00:00:00.000Z');
