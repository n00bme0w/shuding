import Database from 'better-sqlite3';
import path from 'node:path';
import { app } from 'electron';
import { migrate } from './schema';
let db: Database.Database | null = null;

export function getDb() {
  if (db) {
    return db;
  }

  const dir = app.getPath('userData');
  const file = path.join(dir, 'shuding.sqlite3');
  db = new Database(file);
  db.exec(`
    pragma foreign_keys = on;
    create table if not exists schemaMigrations (
      version integer primary key,
      appliedAt text not null
    );
    create table if not exists anchors (
      id text primary key,
      documentId text not null,
      pageIndex integer not null,
      kind text not null,
      quote text not null,
      normalizedQuote text not null,
      pageRect text not null,
      normalizedRect text not null,
      confidence real,
      createdAt text not null,
      updatedAt text not null
    );
    create table if not exists notes (
      id text primary key,
      anchorId text not null references anchors(id) on delete cascade,
      body text not null,
      createdAt text not null,
      updatedAt text not null
    );
    create table if not exists recentDocuments (
      id text primary key,
      path text not null unique,
      name text not null,
      fingerprint text not null unique,
      kind text not null default 'pdf',
      title text,
      author text,
      openedAt text not null
    );
    create index if not exists recentDocuments_openedAt_idx on recentDocuments (openedAt desc);
    create table if not exists ocrPages (
      documentFingerprint text not null,
      pageIndex integer not null,
      resultJson text not null,
      updatedAt text not null,
      primary key (documentFingerprint, pageIndex)
    );
  `);
  migrate(db);

  return db;
}
