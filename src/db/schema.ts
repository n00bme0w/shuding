import type Database from 'better-sqlite3';
const MIGRATIONS: ReadonlyArray<{ version: number; up: (database: Database.Database) => void }> = [
  {
    version: 1,
    up(database) {
      database.exec(`
        create table if not exists aiSettings (
          id integer primary key check (id = 1),
          baseUrl text not null,
          modelId text not null,
          encryptedApiKey text,
          updatedAt text not null
        );
        create table if not exists conversations (
          id text primary key,
          anchorId text not null unique references anchors(id) on delete cascade,
          createdAt text not null,
          updatedAt text not null
        );
        create table if not exists conversationMessages (
          id text primary key,
          conversationId text not null references conversations(id) on delete cascade,
          role text not null check (role in ('user', 'assistant', 'toolResult')),
          content text not null,
          toolName text,
          createdAt text not null,
          payload text not null
        );
        create index if not exists conversationMessages_conversationId_createdAt_idx
          on conversationMessages (conversationId, createdAt);
      `);
    }
  },
  {
    version: 2,
    up(database) {
      // v1 left unused conversation tables whose schema (anchorId NOT NULL) cannot
      // represent ephemeral-selection contexts. Replace them with a durable,
      // context-aware conversations table used to persist session transcripts.
      database.exec(`
        drop table if exists conversationMessages;
        drop table if exists conversations;
        create table if not exists conversations (
          id text primary key,
          documentFingerprint text not null,
          contextKind text not null,
          anchorId text,
          contextJson text not null,
          sourceJson text not null,
          quote text not null,
          pageIndex integer not null,
          messagesJson text not null,
          lastUsedAt text not null,
          createdAt text not null,
          updatedAt text not null
        );
        create index if not exists conversations_document_lastused_idx
          on conversations (documentFingerprint, lastUsedAt desc);
      `);
    }
  },
  {
    version: 3,
    up(database) {
      database.exec(`
        create table if not exists readingStates (
          documentFingerprint text primary key,
          scale real not null,
          currentPage integer not null,
          scrollTop real not null default 0,
          updatedAt text not null
        );
        create index if not exists readingStates_updatedAt_idx
          on readingStates (updatedAt desc);
      `);
    }
  },
  {
    version: 4,
    up(database) {
      const columns = database.prepare('pragma table_info(readingStates)').all() as Array<{ name: string }>;
      const hasScrollTop = columns.some((column) => column.name === 'scrollTop');
      if (!hasScrollTop) {
        database.exec('alter table readingStates add column scrollTop real not null default 0;');
      }
    }
  },
  {
    version: 5,
    up(database) {
      // Enforce one conversation per saved anchor for the Plan-A (quote as axis)
      // invariant. Partial unique index so ephemeral-selection rows (anchorId NULL)
      // coexist freely.
      database.transaction(() => {
        // Drop orphaned saved-anchor rows with no bound anchor.
        database.exec(`
          delete from conversations
          where contextKind = 'saved-anchor'
            and (anchorId is null or anchorId = '');
        `);

        // Keep only the most recently used row per anchorId so the 1:1 index holds.
        const duplicates = database.prepare(`
          select anchorId
          from conversations
          where anchorId is not null and anchorId != ''
          group by anchorId
          having count(*) > 1
        `).all() as Array<{ anchorId: string }>;
        if (duplicates.length > 0) {
          const listConversations = database.prepare(`
            select id, lastUsedAt
            from conversations
            where anchorId = @anchorId
            order by lastUsedAt desc, id desc
          `);
          const deleteRow = database.prepare('delete from conversations where id = @id');
          for (const row of duplicates) {
            const candidates = listConversations.all({ anchorId: row.anchorId }) as Array<{ id: string }>;
            for (const candidate of candidates.slice(1)) {
              deleteRow.run({ id: candidate.id });
            }
          }
        }

        database.exec(`
          create unique index if not exists conversations_anchor_unique
            on conversations (anchorId)
            where anchorId is not null and anchorId != '';
        `);
      })();
    }
  },
  {
    version: 6,
    up(database) {
      database.exec(`
        create table if not exists documentChunks (
          id text primary key,
          documentFingerprint text not null,
          pageIndex integer not null,
          chunkIndex integer not null,
          text text not null,
          createdAt text not null,
          unique(documentFingerprint, pageIndex, chunkIndex)
        );
        create index if not exists documentChunks_document_idx
          on documentChunks (documentFingerprint, pageIndex);
        create virtual table if not exists documentChunksFts using fts5(
          text,
          content='documentChunks',
          content_rowid='rowid'
        );
      `);
      database.exec(`
        insert into documentChunksFts(rowid, text)
        select rowid, text from documentChunks
        where rowid not in (select rowid from documentChunksFts);
      `);
    }
  },
  {
    version: 7,
    up(database) {
      database.exec(`
        create table if not exists bookIndexes (
          documentFingerprint text primary key,
          status text not null check (status in ('building', 'ready', 'declined')),
          chunkCount integer not null default 0,
          updatedAt text not null
        );
      `);
    }
  },
  {
    version: 8,
    up(database) {
      database.exec('alter table readingStates add column pageOffset real;');
    }
  },
  {
    version: 9,
    up(database) {
      // Per-line highlight bands; normalizedRect remains the union bounding box.
      database.exec('alter table anchors add column normalizedRects text;');
    }
  },
  {
    version: 10,
    up(database) {
      const columns = database.prepare('pragma table_info(recentDocuments)').all() as Array<{ name: string }>;
      const names = new Set(columns.map((column) => column.name));
      if (!names.has('kind')) database.exec("alter table recentDocuments add column kind text not null default 'pdf';");
      if (!names.has('title')) database.exec('alter table recentDocuments add column title text;');
      if (!names.has('author')) database.exec('alter table recentDocuments add column author text;');
    }
  },
  // Historical schemas stay intact for compatibility. The withdrawn reading
  // progress feature no longer reads or writes their statistical fields/tables.
  {
    version: 11,
    up(database) {
      database.exec(`
        alter table readingStates add column locationJson text;
        alter table readingStates add column progress real;
        alter table readingStates add column pageCount integer;
        alter table readingStates add column completedAt text;
      `);
    }
  },
  {
    version: 12,
    up(database) {
      database.exec(`
        alter table readingStates add column legacyCompletedAt text;
        alter table readingStates add column achievementSeenAt text;
        update readingStates set legacyCompletedAt = completedAt, completedAt = null;
        create table readingCatalog (documentFingerprint text primary key, kind text not null, pageCount integer not null, unitCfis text, readCount integer not null default 0);
        create table readingPages (documentFingerprint text not null references readingCatalog(documentFingerprint), pageIndex integer not null, activeMs real not null, mask integer not null, basis text not null, readAt text, primary key(documentFingerprint, pageIndex));
        create index readingPages_read_idx on readingPages(documentFingerprint, readAt);
      `);
    }
  },
  {
    version: 13,
    up(database) {
      database.exec([
        'create table documentKnowledge (bookId text primary key, metadataJson text, statusJson text);',
        'create table documentPages (bookId text not null, pageIndex integer not null, profile text not null, text text not null, characters integer not null, source text not null, revision text not null, updatedAt text not null, label text, locator text, primary key(bookId, pageIndex));',
        'alter table documentChunks add column sourceRevision text not null default '+String.fromCharCode(39,39)+';',
        'alter table documentChunks add column startOffset integer not null default 0;',
        'alter table documentChunks add column endOffset integer not null default 0;',
        'create table documentVectors (chunkId text not null references documentChunks(id) on delete cascade, profile text not null, dimensions integer not null, vector blob not null, primary key(chunkId, profile));',
        'create index documentVectors_profile_idx on documentVectors(profile);'
      ].join(' '));
    }
  },
  {
    version: 14,
    up(database) {
      database.exec('create table readingIndexes (id text primary key, documentFingerprint text not null, title text not null, kind text not null, positionKey text not null, positionJson text not null, quote text, createdAt text not null, updatedAt text not null, unique(documentFingerprint,kind,positionKey)); create index readingIndexes_book_idx on readingIndexes(documentFingerprint,updatedAt);');
    }
  }
];

export function migrate(database: Database.Database) {
  const applied = database.prepare('select version from schemaMigrations order by version').all() as Array<{ version: number }>;
  const appliedVersions = new Set(applied.map((row) => row.version));

  database.transaction(() => {
    for (const migration of MIGRATIONS) {
      if (appliedVersions.has(migration.version)) {
        continue;
      }
      migration.up(database);
      database.prepare(
        'insert into schemaMigrations (version, appliedAt) values (@version, @appliedAt)'
      ).run({ version: migration.version, appliedAt: new Date().toISOString() });
    }
  })();
}
