-- Conversation view (epic #81 §82): "me <-> peer ordered by time", last message per peer and
-- unread counts. All three queries filter on (owner, peer) pairs, so index both directions.
CREATE INDEX IF NOT EXISTS idx_messages_from_to_created ON messages(from_email, to_email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_to_from_created ON messages(to_email, from_email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_to_status_from ON messages(to_email, status, from_email);
