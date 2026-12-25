import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";

import Database from "better-sqlite3";

import { migrations, type Migration } from "../src/db/migrations.js";
import { migrateDatabase } from "../src/db/migrator.js";

const backendDirectory = fileURLToPath(new URL("../", import.meta.url));
const baselineTables = [
  "app_state",
  "mounted_folders",
  "videos",
  "playback_state",
  "jobs",
  "remote_sources"
] as const;

type Row = Record<string, unknown>;

function openTempDatabase(t: TestContext): { directory: string; filename: string; db: Database.Database } {
  const directory = mkdtempSync(path.join(tmpdir(), "mikmok-migrator-"));
  const filename = path.join(directory, "mikmok.db");
  const db = new Database(filename);

  t.after(() => {
    if (db.open) {
      db.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  return { directory, filename, db };
}

function getUserVersion(db: Database.Database): number {
  return db.pragma("user_version", { simple: true }) as number;
}

function getTableColumns(db: Database.Database, tableName: string): string[] {
  return (db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>).map((row) => row.name);
}

function listSnapshots(directory: string): string[] {
  const backupDirectory = path.join(directory, "backups");
  if (!existsSync(backupDirectory)) {
    return [];
  }
  return readdirSync(backupDirectory)
    .filter((fileName) => fileName.endsWith(".db"))
    .map((fileName) => path.join(backupDirectory, fileName));
}

function createV0Database(db: Database.Database, withNullablePlaybackStatus = false): void {
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE mounted_folders (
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

    CREATE TABLE videos (
      id TEXT PRIMARY KEY,
      folder_id TEXT NOT NULL REFERENCES mounted_folders(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      source_name TEXT NOT NULL,
      source_path TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      extension TEXT NOT NULL,
      source_size INTEGER NOT NULL,
      source_mtime_ms REAL NOT NULL,
      indexed_at INTEGER NOT NULL,
      ${withNullablePlaybackStatus ? "playback_status TEXT," : ""}
      local_note TEXT
    );

    CREATE TABLE playback_state (
      video_id TEXT PRIMARY KEY,
      play_count INTEGER NOT NULL DEFAULT 0,
      resume_position_seconds REAL NOT NULL DEFAULT 0,
      last_played_at INTEGER,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE jobs (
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

    CREATE TABLE remote_sources (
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

    CREATE TABLE legacy_notes (
      id TEXT PRIMARY KEY,
      note TEXT NOT NULL
    );
  `);

  const timestamp = 1_700_000_000;
  db.prepare(
    "INSERT INTO app_state (key, value) VALUES ('preferences.favorite_video_ids', ?), ('lastActiveVideoId', ?)"
  ).run(JSON.stringify(["local:old-id", "mytube:source:video"]), "local:old-id");

  db.prepare(
    `INSERT INTO mounted_folders (
      id, name, mount_path, is_active, auto_scan, scan_status, last_scanned_at, created_at, updated_at
    ) VALUES (?, ?, ?, 1, 0, 'ready', ?, ?, ?)`
  ).run("folder-1", "旧文件夹", "D:/media/old", timestamp, timestamp, timestamp + 1);

  db.prepare(
    `INSERT INTO videos (
      id, folder_id, title, source_name, source_path, mime_type, extension,
      source_size, source_mtime_ms, indexed_at, local_note
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    "local:old-id",
    "folder-1",
    "旧视频",
    "local",
    "D:/media/old/video.mp4",
    "video/mp4",
    ".mp4",
    12345,
    456.75,
    timestamp,
    "preserve-custom-column"
  );

  db.prepare(
    `INSERT INTO playback_state (
      video_id, play_count, resume_position_seconds, last_played_at, updated_at
    ) VALUES (?, ?, ?, ?, ?)`
  ).run("local:old-id", 3, 12.5, timestamp, timestamp + 2);

  db.prepare(
    `INSERT INTO jobs (id, type, status, payload_json, created_at, updated_at)
     VALUES ('job-running', 'transcode', 'running', ?, ?, ?)`
  ).run(JSON.stringify({ videoId: "local:old-id" }), timestamp, timestamp);

  db.prepare(
    `INSERT INTO remote_sources (
      id, type, enabled, name, base_url, auth_mode, api_key_encrypted,
      session_cookie_encrypted, scope_mode, collection_ids_json, author_keys_json,
      last_validated_at, created_at, updated_at
    ) VALUES (?, 'mytube', 1, ?, ?, 'cookie', ?, ?, 'selected', ?, ?, ?, ?, ?)`
  ).run(
    "remote-1",
    "MyTube",
    "https://example.invalid",
    "encrypted-api-key",
    "encrypted-session-cookie",
    '["collection-1"]',
    '["author-1"]',
    timestamp,
    timestamp,
    timestamp + 1
  );

  db.prepare("INSERT INTO legacy_notes (id, note) VALUES ('note-1', 'keep custom table')").run();
  db.pragma("user_version = 0");
}

function snapshotRows(db: Database.Database, tableNames: readonly string[]): Record<string, Row[]> {
  return Object.fromEntries(
    tableNames.map((tableName) => [
      tableName,
      db.prepare(`SELECT * FROM ${tableName}`).all() as Row[]
    ])
  );
}

function assertOriginalRowsPreserved(db: Database.Database, before: Record<string, Row[]>): void {
  for (const [tableName, originalRows] of Object.entries(before)) {
    const actualRows = db.prepare(`SELECT * FROM ${tableName}`).all() as Row[];
    assert.equal(actualRows.length, originalRows.length, `${tableName} row count changed`);

    for (const originalRow of originalRows) {
      const expectedEntries = Object.entries(originalRow).filter(([columnName, value]) => {
        return !(
          tableName === "videos" &&
          columnName === "playback_status" &&
          (value === null || value === "")
        );
      });

      const found = actualRows.some((actualRow) =>
        expectedEntries.every(([columnName, value]) => actualRow[columnName] === value)
      );
      assert.ok(found, `${tableName} row was not preserved: ${JSON.stringify(originalRow)}`);
    }
  }
}

function assertHealthy(db: Database.Database): void {
  const integrityRows = db.pragma("integrity_check") as Array<{ integrity_check: string }>;
  assert.deepEqual(integrityRows, [{ integrity_check: "ok" }]);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
}

test("empty database initializes to latest version once without repeated snapshots", (t) => {
  const { directory, db } = openTempDatabase(t);

  const result = migrateDatabase(db);
  assert.equal(result.previousVersion, 0);
  assert.equal(result.version, migrations.at(-1)?.version);
  assert.equal(getUserVersion(db), migrations.at(-1)?.version);
  assert.equal(listSnapshots(directory).length, 1);

  for (const tableName of baselineTables) {
    assert.ok(getTableColumns(db, tableName).length > 0, `${tableName} should exist`);
  }
  assert.ok(getTableColumns(db, "videos").includes("playback_status"));
  assertHealthy(db);

  const second = migrateDatabase(db);
  assert.equal(second.snapshotPath, null);
  assert.equal(getUserVersion(db), migrations.at(-1)?.version);
  assert.equal(listSnapshots(directory).length, 1);
});

for (const withNullablePlaybackStatus of [false, true]) {
  const label = withNullablePlaybackStatus
    ? "existing nullable playback_status is normalized"
    : "early videos schema is upgraded";

  test(`v0 preserves all business data and custom columns: ${label}`, (t) => {
    const { directory, db } = openTempDatabase(t);
    createV0Database(db, withNullablePlaybackStatus);
    const before = snapshotRows(db, [...baselineTables, "legacy_notes"]);

    const result = migrateDatabase(db);
    assert.equal(result.version, migrations.at(-1)?.version);
    assert.equal(getUserVersion(db), migrations.at(-1)?.version);
    assertOriginalRowsPreserved(db, before);
    assertHealthy(db);

    const video = db.prepare("SELECT playback_status FROM videos WHERE id = 'local:old-id'").get() as Row;
    assert.equal(video.playback_status, "direct");
    assert.equal(
      (db.prepare("SELECT status FROM jobs WHERE id = 'job-running'").get() as Row).status,
      "running",
      "schema migration must not recover jobs"
    );

    const snapshots = listSnapshots(directory);
    assert.equal(snapshots.length, 1);
    const snapshotPath = snapshots[0];
    assert.ok(snapshotPath);
    assert.match(path.basename(snapshotPath), new RegExp(`^mikmok-pre-v0-to-v${migrations.at(-1)?.version}-.+\\.db$`));

    const restoredPath = path.join(directory, "restored.db");
    copyFileSync(snapshotPath, restoredPath);
    const restored = new Database(restoredPath, { readonly: true, fileMustExist: true });
    try {
      assert.equal(getUserVersion(restored), 0);
      assert.equal(
        (restored.prepare("SELECT value FROM app_state WHERE key = 'preferences.favorite_video_ids'").get() as Row)
          .value,
        '["local:old-id","mytube:source:video"]'
      );
      assert.equal(
        (restored.prepare("SELECT local_note FROM videos WHERE id = 'local:old-id'").get() as Row).local_note,
        "preserve-custom-column"
      );
      assertHealthy(restored);
    } finally {
      restored.close();
    }
  });
}

test("multiple pending migrations run in order", (t) => {
  const { directory, db } = openTempDatabase(t);
  const nextVersion = (migrations.at(-1)?.version ?? 0) + 1;
  const testMigrations: Migration[] = [
    ...migrations,
    {
      version: nextVersion,
      up(database) {
        database.exec("ALTER TABLE mounted_folders ADD COLUMN synthetic_pending_column TEXT");
      }
    }
  ];

  const result = migrateDatabase(db, testMigrations);
  assert.equal(result.version, nextVersion);
  assert.equal(getUserVersion(db), nextVersion);
  assert.ok(getTableColumns(db, "mounted_folders").includes("synthetic_pending_column"));
  assert.match(path.basename(result.snapshotPath ?? ""), new RegExp(`pre-v0-to-v${nextVersion}`));
  assert.equal(listSnapshots(directory).length, 1);

  const second = migrateDatabase(db, testMigrations);
  assert.equal(second.snapshotPath, null);
  assert.equal(listSnapshots(directory).length, 1);
});

test("failed later migration rolls back its changes and retains the snapshot", (t) => {
  const { directory, db } = openTempDatabase(t);
  const nextVersion = (migrations.at(-1)?.version ?? 0) + 1;
  createV0Database(db);
  const before = snapshotRows(db, [...baselineTables, "legacy_notes"]);
  const testMigrations: Migration[] = [
    ...migrations,
    {
      version: nextVersion,
      up(database) {
        database.exec("ALTER TABLE jobs ADD COLUMN synthetic_failed_column TEXT");
        database.prepare("UPDATE jobs SET status = 'failed' WHERE id = 'job-running'").run();
        throw new Error("injected migration failure");
      }
    }
  ];

  assert.throws(
    () => migrateDatabase(db, testMigrations),
    new RegExp(`v${(migrations.at(-1)?.version ?? 0)} -> v${nextVersion} failed and was rolled back[\\s\\S]*pre-v0-to-v${nextVersion}`)
  );
  assert.equal(db.inTransaction, false);
  assert.equal(getUserVersion(db), migrations.at(-1)?.version);
  assert.equal(getTableColumns(db, "jobs").includes("synthetic_failed_column"), false);
  assertOriginalRowsPreserved(db, before);
  assert.equal((db.prepare("SELECT status FROM jobs WHERE id = 'job-running'").get() as Row).status, "running");

  const snapshots = listSnapshots(directory);
  assert.equal(snapshots.length, 1);
  assert.ok(existsSync(snapshots[0] ?? ""));
});

test("WAL-mode snapshot opens independently and contains committed WAL data", (t) => {
  const { directory, filename, db } = openTempDatabase(t);
  createV0Database(db);
  db.pragma("journal_mode = WAL");
  db.prepare("UPDATE app_state SET value = ? WHERE key = 'preferences.favorite_video_ids'").run('["wal-committed"]');

  const result = migrateDatabase(db);
  assert.ok(result.snapshotPath);
  assert.ok(existsSync(`${filename}-wal`) || existsSync(filename));

  const snapshot = new Database(result.snapshotPath, { readonly: true, fileMustExist: true });
  try {
    assert.equal(getUserVersion(snapshot), 0);
    assert.equal(
      (snapshot.prepare("SELECT value FROM app_state WHERE key = 'preferences.favorite_video_ids'").get() as Row)
        .value,
      '["wal-committed"]'
    );
    assertHealthy(snapshot);
  } finally {
    snapshot.close();
  }

  assert.equal(getUserVersion(db), migrations.at(-1)?.version);
});

test("database newer than supported version is rejected without changes or snapshot", (t) => {
  const { directory, db } = openTempDatabase(t);
  db.exec("CREATE TABLE future_marker (id TEXT PRIMARY KEY)");
  const latestVersion = migrations.at(-1)?.version ?? 0;
  db.pragma(`user_version = ${latestVersion + 1}`);

  assert.throws(
    () => migrateDatabase(db),
    new RegExp(`schema v${latestVersion + 1}, newer than the supported v${latestVersion}`)
  );
  assert.equal(getUserVersion(db), latestVersion + 1);
  assert.ok(getTableColumns(db, "future_marker").includes("id"));
  assert.deepEqual(listSnapshots(directory), []);
});

test("environment variables select isolated DB/uploads and repeated initialization is safe", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "mikmok-env-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const dbPath = path.join(directory, "nested", "custom.db");
  const uploadsDir = path.join(directory, "custom-uploads");
  const script = `
    import assert from "node:assert/strict";
    import path from "node:path";
    import { db, dbConfig, initializeDatabase } from "./src/db/index.js";
    import { env } from "./src/config/env.js";
    import { jobService } from "./src/services/jobs/jobService.js";
    import { uploadStoreService } from "./src/services/storage/uploadStore.js";

    assert.equal(dbConfig.filename, path.resolve(process.env.MIKMOK_DB_PATH));
    assert.equal(env.uploadsDir, path.resolve(process.env.MIKMOK_UPLOADS_DIR));
    assert.equal(db.pragma("user_version", { simple: true }), 2);

    initializeDatabase();
    initializeDatabase();

    db.prepare(
      "INSERT INTO jobs (id, type, status, payload_json, created_at, updated_at) VALUES (?, 'transcode', 'running', '{}', 1, 1)"
    ).run("job-env");
    initializeDatabase();
    assert.equal(db.prepare("SELECT status FROM jobs WHERE id = 'job-env'").get().status, "running");

    jobService.recoverInterruptedJobs();
    assert.equal(db.prepare("SELECT status FROM jobs WHERE id = 'job-env'").get().status, "queued");
    assert.equal(uploadStoreService.getVideosDirectory(), path.join(env.uploadsDir, "videos"));
    assert.equal(uploadStoreService.getTempDirectory(), path.join(env.uploadsDir, "tmp"));
    db.close();
    console.log("ENV_CHILD_OK");
  `;

  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
    cwd: backendDirectory,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      NODE_ENV: "test",
      MIKMOK_DB_PATH: dbPath,
      MIKMOK_UPLOADS_DIR: uploadsDir
    }
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, /ENV_CHILD_OK/);
  assert.ok(existsSync(dbPath));
  assert.equal(listSnapshots(path.dirname(dbPath)).length, 1);
  for (const subdirectory of ["videos", "tmp", "transcodes", "thumbnails", "thumbnails-sm"]) {
    assert.ok(existsSync(path.join(uploadsDir, subdirectory)), `${subdirectory} should be in custom uploads dir`);
  }
});
