export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA auto_vacuum = INCREMENTAL;
PRAGMA journal_size_limit = 67108864;
PRAGMA secure_delete = ON;

CREATE TABLE IF NOT EXISTS host_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (parent_id) REFERENCES host_folders(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS hosts (
  id TEXT PRIMARY KEY,
  alias TEXT NOT NULL,
  hostname TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22,
  username TEXT NOT NULL DEFAULT 'root',
  folder_id TEXT,
  auth_method TEXT NOT NULL DEFAULT 'password',
  accounts_json TEXT NOT NULL DEFAULT '[]',
  addresses_json TEXT NOT NULL DEFAULT '[]',
  jump_chains_json TEXT NOT NULL DEFAULT '[]',
  default_connection_mode TEXT,
  notes_gzip BLOB,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (folder_id) REFERENCES host_folders(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  custom_commands_json TEXT NOT NULL DEFAULT '[]',
  local_dirs_json TEXT NOT NULL DEFAULT '[]',
  local_files_json TEXT NOT NULL DEFAULT '[]',
  host_ids_json TEXT NOT NULL DEFAULT '[]',
  host_account_scope_json TEXT NOT NULL DEFAULT '{}',
  is_pinned INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  project_id TEXT,
  local_dirs_json TEXT NOT NULL DEFAULT '[]',
  local_files_json TEXT NOT NULL DEFAULT '[]',
  host_ids_json TEXT NOT NULL DEFAULT '[]',
  host_account_scope_json TEXT NOT NULL DEFAULT '{}',
  model_id TEXT,
  reasoning_effort TEXT,
  model_changes_json TEXT NOT NULL DEFAULT '[]',
  is_pinned INTEGER NOT NULL DEFAULT 0,
  is_unread INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  archived_at INTEGER,
  archive_reason TEXT,
  deleted_at INTEGER,
  storage_bytes INTEGER NOT NULL DEFAULT 0,
  last_accessed_at INTEGER NOT NULL DEFAULT 0,
  title_auto_round INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  parts_json TEXT NOT NULL DEFAULT '',
  parts_codec TEXT NOT NULL DEFAULT 'json',
  parts_blob BLOB,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  is_streaming INTEGER NOT NULL DEFAULT 0,
  status TEXT,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_thread_created
  ON messages(thread_id, created_at);

CREATE TABLE IF NOT EXISTS message_model_history (
  message_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  messages_json TEXT NOT NULL DEFAULT '',
  messages_codec TEXT NOT NULL DEFAULT 'json',
  messages_blob BLOB,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_message_model_history_thread
  ON message_model_history(thread_id);

CREATE TABLE IF NOT EXISTS thread_project_scopes (
  thread_id TEXT PRIMARY KEY,
  project_id TEXT,
  project_name TEXT,
  prompt_hash TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS subagent_runs (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  parent_message_id TEXT,
  approval_policy TEXT,
  allow_local_execution INTEGER,
  title TEXT NOT NULL,
  role TEXT,
  host_id TEXT NOT NULL,
  host_alias TEXT NOT NULL,
  model_id TEXT,
  model_label TEXT,
  status TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  result_summary TEXT,
  messages_json TEXT NOT NULL DEFAULT '[]',
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_subagent_runs_thread
  ON subagent_runs(thread_id, updated_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  message_id TEXT,
  tool_call_id TEXT,
  host_id TEXT NOT NULL,
  host_alias TEXT NOT NULL,
  timestamp_label TEXT NOT NULL,
  command TEXT NOT NULL,
  summary TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL,
  session_id TEXT,
  output_preview TEXT,
  output_gzip BLOB,
  output_path TEXT,
  output_size INTEGER,
  duration_ms INTEGER,
  exit_code INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_host_created
  ON audit_logs(host_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_thread_created
  ON audit_logs(thread_id, created_at);

CREATE TABLE IF NOT EXISTS context_summaries (
  thread_id TEXT PRIMARY KEY,
  prefix_hash TEXT NOT NULL,
  summary_text TEXT NOT NULL,
  compacted_message_count INTEGER NOT NULL,
  estimated_tokens INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS exec_sessions (
  session_id TEXT PRIMARY KEY,
  thread_id TEXT,
  kind TEXT NOT NULL,
  host_id TEXT NOT NULL DEFAULT '',
  host_alias TEXT NOT NULL DEFAULT '',
  command TEXT NOT NULL,
  cwd TEXT,
  tty INTEGER NOT NULL DEFAULT 0,
  background_task INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'unknown',
  label TEXT,
  running INTEGER NOT NULL DEFAULT 1,
  exit_code INTEGER,
  transcript TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_exec_sessions_created
  ON exec_sessions(created_at DESC);

CREATE TABLE IF NOT EXISTS port_forwards (
  id TEXT PRIMARY KEY,
  name TEXT,
  direction TEXT NOT NULL,
  host_id TEXT NOT NULL,
  host_alias TEXT NOT NULL,
  bind_address TEXT NOT NULL,
  bind_port INTEGER NOT NULL,
  target_host TEXT NOT NULL,
  target_port INTEGER NOT NULL,
  address_id TEXT,
  account_id TEXT,
  jump_chain_id TEXT,
  hop_targets_json TEXT,
  direct INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_port_forwards_created
  ON port_forwards(created_at ASC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`
