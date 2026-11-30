import { DatabaseSync } from 'node:sqlite';

export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'admin');
    CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY AUTOINCREMENT, model TEXT NOT NULL, number TEXT NOT NULL DEFAULT '', state TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), version INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS records_model_state ON records(model,archived,state,id);
    CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY AUTOINCREMENT, record_id INTEGER NOT NULL REFERENCES records(id), user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), csrf TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS conversions(booking_id INTEGER PRIMARY KEY REFERENCES records(id), job_id INTEGER UNIQUE NOT NULL REFERENCES records(id));
    CREATE TABLE IF NOT EXISTS attachments(id INTEGER PRIMARY KEY AUTOINCREMENT, record_id INTEGER NOT NULL REFERENCES records(id), name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS automatic_transfer_runs(
      rule_id INTEGER NOT NULL REFERENCES records(id), period_start TEXT NOT NULL,
      journal_id INTEGER NOT NULL UNIQUE REFERENCES records(id), PRIMARY KEY(rule_id,period_start)
    );
    CREATE TABLE IF NOT EXISTS edi_import_items(
      template_id INTEGER NOT NULL REFERENCES records(id), external_key TEXT NOT NULL,
      record_id INTEGER NOT NULL UNIQUE REFERENCES records(id), fingerprint TEXT NOT NULL,
      PRIMARY KEY(template_id,external_key)
    );
    CREATE TABLE IF NOT EXISTS bank_statement_lines(
      id INTEGER PRIMARY KEY, journal_id INTEGER NOT NULL REFERENCES records(id), external_id TEXT NOT NULL,
      date TEXT NOT NULL, currency TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents<>0),
      description TEXT NOT NULL, reference TEXT NOT NULL, partner TEXT NOT NULL, imported_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL, record_id INTEGER REFERENCES records(id), line_index INTEGER,
      UNIQUE(journal_id,external_id), UNIQUE(record_id,line_index),
      CHECK((record_id IS NULL)=(line_index IS NULL))
    );`);
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function recordFromRow(row) {
  if (!row) return null;
  return { id: row.id, model: row.model, number: row.number, state: row.state, values: JSON.parse(row.data), version: row.version, archived: !!row.archived, createdAt: row.created_at, updatedAt: row.updated_at };
}
