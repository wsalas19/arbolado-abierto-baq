export const SCHEMA_VERSION = 3;

const MIGRATION_1 = `
CREATE TABLE IF NOT EXISTS schema_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  label TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'collaborator' CHECK (tier IN ('collaborator','trusted')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','duplicate','withdrawn')),
  payload_json TEXT,
  notes TEXT,
  lat REAL NOT NULL CHECK (lat BETWEEN 10.85 AND 11.10),
  lon REAL NOT NULL CHECK (lon BETWEEN -74.95 AND -74.70),
  cell TEXT NOT NULL,
  species TEXT NOT NULL,
  contact_enc TEXT,
  contact_key_id TEXT,
  created_by_key TEXT NOT NULL REFERENCES api_keys(key_id),
  receipt_hash TEXT NOT NULL,
  license_id TEXT NOT NULL DEFAULT 'CC-BY-4.0',
  license_consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_at TEXT,
  reviewer TEXT,
  review_reason TEXT,
  review_note TEXT,
  duplicate_of TEXT,
  compacted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sub_status ON submissions(status, created_at, id);
CREATE INDEX IF NOT EXISTS idx_sub_cell ON submissions(cell, species);
CREATE INDEX IF NOT EXISTS idx_sub_creator ON submissions(created_by_key, created_at, id);

CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('open','completed','abandoned')),
  created_at TEXT NOT NULL,
  completed_at TEXT,
  tree_count INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  snapshot_version TEXT
);

CREATE TABLE IF NOT EXISTS additions (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL UNIQUE REFERENCES submissions(id),
  payload_json TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  cell TEXT NOT NULL,
  species TEXT NOT NULL,
  created_at TEXT NOT NULL,
  export_batch TEXT REFERENCES exports(id)
);
CREATE INDEX IF NOT EXISTS idx_additions_live ON additions(export_batch, created_at, id);
CREATE INDEX IF NOT EXISTS idx_additions_cell ON additions(cell, species);

CREATE TABLE IF NOT EXISTS export_items (
  addition_id TEXT PRIMARY KEY REFERENCES additions(id),
  export_id TEXT NOT NULL REFERENCES exports(id),
  position INTEGER NOT NULL,
  UNIQUE (export_id, position)
);
CREATE INDEX IF NOT EXISTS idx_export_items_batch ON export_items(export_id, position);

CREATE TABLE IF NOT EXISTS submission_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id TEXT NOT NULL REFERENCES submissions(id),
  event TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  data_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_submission ON submission_events(submission_id, id);

CREATE TABLE IF NOT EXISTS idempotency (
  key_id TEXT NOT NULL REFERENCES api_keys(key_id),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  submission_id TEXT NOT NULL UNIQUE REFERENCES submissions(id),
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (key_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_idempotency_expiry ON idempotency(expires_at);

CREATE TABLE IF NOT EXISTS token_buckets (
  bucket_key TEXT PRIMARY KEY,
  tokens REAL NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_counters (
  counter_key TEXT PRIMARY KEY,
  value INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sequences (
  name TEXT PRIMARY KEY,
  next_value INTEGER NOT NULL
);
`;

const MIGRATION_2 = `
CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  key_valid_days INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  revoked_at TEXT,
  key_id TEXT,
  key_expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_invitations_created ON invitations(created_at, id);
`;

const MIGRATION_3 = `
ALTER TABLE invitations ADD COLUMN role TEXT NOT NULL DEFAULT 'collaborator';
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  key_id TEXT NOT NULL REFERENCES api_keys(key_id),
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_key ON sessions(key_id);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);
`;

const MIGRATIONS: readonly string[] = [MIGRATION_1, MIGRATION_2, MIGRATION_3];

// Workerd Durable Object SQLite rejects `PRAGMA user_version` with SQLITE_AUTH.
// The applied schema version is kept in the single-row `schema_meta` table.
function readSchemaVersion(sql: SqlStorage): number {
  const table = sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    .toArray();
  if (table.length === 0) return 0;
  const row = sql.exec('SELECT version FROM schema_meta WHERE id = 1').toArray()[0];
  return row ? Number(row['version']) : 0;
}

export function migrate(storage: DurableObjectStorage): void {
  if (MIGRATIONS.length !== SCHEMA_VERSION) {
    throw new Error('SCHEMA_VERSION does not match migrations');
  }
  const sql = storage.sql;
  const current = readSchemaVersion(sql);
  if (current > SCHEMA_VERSION) {
    throw new Error(`Schema version ${current} is newer than supported ${SCHEMA_VERSION}`);
  }
  for (let index = current; index < MIGRATIONS.length; index += 1) {
    const targetVersion = index + 1;
    const statements = MIGRATIONS[index];
    storage.transactionSync(() => {
      sql.exec(statements);
      sql.exec(
        `INSERT INTO schema_meta (id, version) VALUES (1, ${targetVersion}) ON CONFLICT(id) DO UPDATE SET version = excluded.version`,
      );
    });
  }
}
