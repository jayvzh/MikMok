import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { migrations, type Migration } from "./migrations.js";

type IntegrityRow = {
  integrity_check: string;
};

type ForeignKeyViolationRow = Record<string, unknown>;

export type MigrationResult = {
  previousVersion: number;
  version: number;
  snapshotPath: string | null;
};

function getUserVersion(db: Database.Database): number {
  return db.pragma("user_version", { simple: true }) as number;
}

function checkDatabaseIntegrity(db: Database.Database): void {
  const integrityRows = db.pragma("integrity_check") as IntegrityRow[];
  if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
    const details = integrityRows.slice(0, 5).map((row) => row.integrity_check).join("; ");
    throw new Error(`SQLite integrity_check failed: ${details || "unknown integrity error"}`);
  }

  const violations = db.pragma("foreign_key_check") as ForeignKeyViolationRow[];
  if (violations.length > 0) {
    throw new Error(`SQLite foreign_key_check found ${violations.length} violation(s); migration stopped.`);
  }
}

function verifySnapshot(snapshotPath: string, expectedVersion: number): void {
  const snapshot = new Database(snapshotPath, { readonly: true, fileMustExist: true });

  try {
    const integrityRows = snapshot.pragma("integrity_check") as IntegrityRow[];
    if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
      throw new Error("snapshot integrity_check did not return ok");
    }

    const snapshotVersion = getUserVersion(snapshot);
    if (snapshotVersion !== expectedVersion) {
      throw new Error(`snapshot user_version is ${snapshotVersion}, expected ${expectedVersion}`);
    }
  } finally {
    snapshot.close();
  }
}

function createSnapshot(db: Database.Database, fromVersion: number, toVersion: number): string {
  if (db.memory) {
    throw new Error("Cannot create a pre-migration snapshot for an in-memory database.");
  }

  const databasePath = path.resolve(db.name);
  const backupDirectory = path.join(path.dirname(databasePath), "backups");
  mkdirSync(backupDirectory, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const databaseStem = path.basename(databasePath, path.extname(databasePath));
  const snapshotPath = path.join(
    backupDirectory,
    `${databaseStem}-pre-v${fromVersion}-to-v${toVersion}-${timestamp}-${process.pid}-${randomUUID().slice(0, 8)}.db`
  );

  try {
    db.prepare("VACUUM INTO ?").run(snapshotPath);
    verifySnapshot(snapshotPath, fromVersion);
  } catch (error) {
    throw new Error(
      `Failed to create or verify pre-migration snapshot at ${snapshotPath}. Migration was not started; the file, if present, was retained.`,
      { cause: error }
    );
  }

  return snapshotPath;
}

export function migrateDatabase(
  db: Database.Database,
  migrationList: readonly Migration[] = migrations
): MigrationResult {
  const targetVersion = migrationList.at(-1)?.version ?? 0;
  const previousVersion = getUserVersion(db);

  if (!Number.isInteger(previousVersion) || previousVersion < 0) {
    throw new Error(`Invalid SQLite user_version ${previousVersion}; refusing to migrate ${db.name}.`);
  }

  if (previousVersion > targetVersion) {
    throw new Error(
      `Database ${db.name} uses schema v${previousVersion}, newer than the supported v${targetVersion}. ` +
        "Refusing to downgrade or modify it; use a compatible MikMok version."
    );
  }

  db.pragma("foreign_keys = ON");

  if (previousVersion === targetVersion) {
    db.pragma("journal_mode = WAL");
    return { previousVersion, version: targetVersion, snapshotPath: null };
  }

  db.pragma("journal_mode = WAL");
  const snapshotPath = createSnapshot(db, previousVersion, targetVersion);
  let version = previousVersion;

  for (const migration of migrationList) {
    if (migration.version <= previousVersion) {
      continue;
    }

    if (migration.version !== version + 1) {
      throw new Error(`Migration sequence gap: expected v${version + 1}, found v${migration.version}.`);
    }

    const apply = db.transaction(() => {
      migration.up(db);
      checkDatabaseIntegrity(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });

    try {
      apply.immediate();
    } catch (error) {
      throw new Error(
        `Database migration v${version} -> v${migration.version} failed and was rolled back. ` +
          `The pre-migration snapshot is retained at ${snapshotPath}. ` +
          "Stop MikMok before restoring that snapshot and retain the current database for diagnosis.",
        { cause: error }
      );
    }

    version = migration.version;
  }

  return { previousVersion, version, snapshotPath };
}
