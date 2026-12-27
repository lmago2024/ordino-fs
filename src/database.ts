import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(filename: string): DatabaseSync {
  mkdirSync(dirname(filename), { recursive: true });
  const database = new DatabaseSync(filename);
  database.exec("PRAGMA foreign_keys = ON");
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const migration = database.prepare(
    "SELECT version FROM schema_migrations WHERE version = ?",
  ).get(1);

  if (!migration) {
    database.exec(`
      BEGIN;
      CREATE TABLE scan_sessions (
        id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running', 'completed')),
        started_at TEXT NOT NULL,
        completed_at TEXT,
        entry_count INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE filesystem_entries (
        scan_id TEXT NOT NULL REFERENCES scan_sessions(id),
        relative_path TEXT NOT NULL,
        parent_path TEXT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('file', 'directory', 'symlink', 'other')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'error', 'unsupported', 'missing')),
        size INTEGER,
        modified_at TEXT,
        mode INTEGER,
        sha256 TEXT,
        link_target TEXT,
        error TEXT,
        PRIMARY KEY (scan_id, relative_path)
      );
      CREATE INDEX filesystem_entries_hash_idx
        ON filesystem_entries(scan_id, status, sha256);
      CREATE INDEX filesystem_entries_parent_idx
        ON filesystem_entries(scan_id, parent_path);
      INSERT INTO schema_migrations (version, applied_at)
        VALUES (1, CURRENT_TIMESTAMP);
      COMMIT;
    `);
  }

  return database;
}

export function transaction<T>(database: DatabaseSync, operation: () => T): T {
  database.exec("BEGIN");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
