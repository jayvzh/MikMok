import type Database from "better-sqlite3";

type TableInfoRow = {
  name: string;
};

type TableState = {
  columns: Set<string>;
  rowCount: number;
};

export type Migration = {
  version: number;
  up(db: Database.Database): void;
};

const requiredColumns: Record<string, readonly string[]> = {
  app_state: ["key", "value"],
  mounted_folders: [
    "id",
    "name",
    "mount_path",
    "is_active",
    "auto_scan",
    "scan_interval_minutes",
    "max_depth",
    "scan_status",
    "last_scanned_at",
    "created_at",
    "updated_at"
  ],
  videos: [
    "id",
    "folder_id",
    "title",
    "source_name",
    "source_path",
    "mime_type",
    "extension",
    "source_size",
    "source_mtime_ms",
    "indexed_at",
    "container",
    "video_codec",
    "audio_codec",
    "duration_seconds",
    "width",
    "height",
    "fps",
    "thumbnail_path",
    "thumbnail_sm_path",
    "playback_path",
    "playback_status"
  ],
  playback_state: ["video_id", "play_count", "resume_position_seconds", "last_played_at", "updated_at"],
  jobs: [
    "id",
    "type",
    "status",
    "related_entity_type",
    "related_entity_id",
    "payload_json",
    "progress_current",
    "progress_total",
    "progress_message",
    "attempt_count",
    "last_error",
    "created_at",
    "started_at",
    "finished_at",
    "updated_at"
  ],
  remote_sources: [
    "id",
    "type",
    "enabled",
    "name",
    "base_url",
    "auth_mode",
    "api_key_encrypted",
    "session_cookie_encrypted",
    "scope_mode",
    "collection_ids_json",
    "author_keys_json",
    "last_validated_at",
    "created_at",
    "updated_at"
  ]
};

const requiredIndexes = [
  "idx_mounted_folders_active",
  "idx_videos_folder_mtime",
  "idx_videos_mtime",
  "idx_videos_playback_status",
  "idx_jobs_status_created_at",
  "idx_jobs_related_entity",
  "idx_remote_sources_type_enabled"
] as const;

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function getTableColumns(db: Database.Database, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${quoteIdentifier(tableName)})`).all() as TableInfoRow[];
  return new Set(rows.map((row) => row.name));
}

function inspectExistingTables(db: Database.Database): Map<string, TableState> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;

  return new Map(
    tables.map(({ name }) => {
      const row = db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(name)}`).get() as { count: number };
      return [name, { columns: getTableColumns(db, name), rowCount: row.count }];
    })
  );
}

function assertPreservedTables(db: Database.Database, before: Map<string, TableState>): void {
  for (const [tableName, previous] of before) {
    const currentColumns = getTableColumns(db, tableName);

    for (const columnName of previous.columns) {
      if (!currentColumns.has(columnName)) {
        throw new Error(`v1 migration would remove ${tableName}.${columnName}; migration stopped.`);
      }
    }

    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(tableName)}`).get() as { count: number };
    if (row.count !== previous.rowCount) {
      throw new Error(`v1 migration changed row count for ${tableName}: ${previous.rowCount} -> ${row.count}.`);
    }
  }
}

function addMissingVideoColumns(db: Database.Database): void {
  const columns: Array<[string, string]> = [
    ["container", "TEXT"],
    ["video_codec", "TEXT"],
    ["audio_codec", "TEXT"],
    ["duration_seconds", "REAL"],
    ["width", "INTEGER"],
    ["height", "INTEGER"],
    ["fps", "REAL"],
    ["thumbnail_path", "TEXT"],
    ["thumbnail_sm_path", "TEXT"],
    ["playback_path", "TEXT"],
    ["playback_status", "TEXT NOT NULL DEFAULT 'direct'"]
  ];
  const existingColumns = getTableColumns(db, "videos");

  for (const [columnName, definition] of columns) {
    if (!existingColumns.has(columnName)) {
      db.exec(`ALTER TABLE videos ADD COLUMN ${columnName} ${definition}`);
    }
  }
}

function assertV1Schema(db: Database.Database): void {
  for (const [tableName, columns] of Object.entries(requiredColumns)) {
    const existingColumns = getTableColumns(db, tableName);
    const missingColumns = columns.filter((columnName) => !existingColumns.has(columnName));

    if (existingColumns.size === 0) {
      throw new Error(`v1 schema validation failed: required table ${tableName} is missing.`);
    }

    if (missingColumns.length > 0) {
      throw new Error(`v1 schema validation failed: ${tableName} is missing columns ${missingColumns.join(", ")}.`);
    }
  }

  const indexes = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map(
      (row) => row.name
    )
  );
  const missingIndexes = requiredIndexes.filter((indexName) => !indexes.has(indexName));

  if (missingIndexes.length > 0) {
    throw new Error(`v1 schema validation failed: missing indexes ${missingIndexes.join(", ")}.`);
  }
}

function migrateV0ToV1(db: Database.Database): void {
  const before = inspectExistingTables(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mounted_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mount_path TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      auto_scan INTEGER NOT NULL DEFAULT 0,
      scan_interval_minutes INTEGER,
      max_depth INTEGER,
      scan_status TEXT NOT NULL DEFAULT 'pending',
      last_scanned_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mounted_folders_active
      ON mounted_folders(is_active, updated_at DESC);

    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY,
      folder_id TEXT NOT NULL REFERENCES mounted_folders(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      source_name TEXT NOT NULL,
      source_path TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      extension TEXT NOT NULL,
      source_size INTEGER NOT NULL,
      source_mtime_ms REAL NOT NULL,
      indexed_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_videos_folder_mtime
      ON videos(folder_id, source_mtime_ms DESC);

    CREATE INDEX IF NOT EXISTS idx_videos_mtime
      ON videos(source_mtime_ms DESC);

    CREATE TABLE IF NOT EXISTS playback_state (
      video_id TEXT PRIMARY KEY,
      play_count INTEGER NOT NULL DEFAULT 0,
      resume_position_seconds REAL NOT NULL DEFAULT 0,
      last_played_at INTEGER,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      related_entity_type TEXT,
      related_entity_id TEXT,
      payload_json TEXT NOT NULL,
      progress_current INTEGER NOT NULL DEFAULT 0,
      progress_total INTEGER NOT NULL DEFAULT 0,
      progress_message TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_status_created_at
      ON jobs(status, created_at ASC);

    CREATE INDEX IF NOT EXISTS idx_jobs_related_entity
      ON jobs(related_entity_type, related_entity_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS remote_sources (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      auth_mode TEXT NOT NULL,
      api_key_encrypted TEXT,
      session_cookie_encrypted TEXT,
      scope_mode TEXT NOT NULL,
      collection_ids_json TEXT NOT NULL DEFAULT '[]',
      author_keys_json TEXT NOT NULL DEFAULT '[]',
      last_validated_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_remote_sources_type_enabled
      ON remote_sources(type, enabled, updated_at DESC);
  `);

  addMissingVideoColumns(db);

  db.prepare("UPDATE videos SET playback_status = 'direct' WHERE playback_status IS NULL OR playback_status = ''").run();
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_videos_playback_status
      ON videos(playback_status, source_mtime_ms DESC);
  `);

  assertPreservedTables(db, before);
  assertV1Schema(db);
}

function migrateV1ToV2(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS video_categories (
      video_id TEXT NOT NULL,
      category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (video_id, category_id)
    );

    CREATE INDEX IF NOT EXISTS idx_video_categories_category
      ON video_categories(category_id, video_id);

    CREATE TABLE IF NOT EXISTS favorite_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS favorite_folder_items (
      folder_id TEXT NOT NULL REFERENCES favorite_folders(id) ON DELETE CASCADE,
      video_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (folder_id, video_id)
    );

    CREATE INDEX IF NOT EXISTS idx_favorite_items_video
      ON favorite_folder_items(video_id, created_at DESC);
  `);
}

export const migrations: readonly Migration[] = [
  { version: 1, up: migrateV0ToV1 },
  { version: 2, up: migrateV1ToV2 }
];
