import { mkdirSync } from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { env } from "../config/env.js";
import { migrateDatabase } from "./migrator.js";

const filename = path.resolve(env.dbFile);
mkdirSync(path.dirname(filename), { recursive: true });

export const dbConfig = {
  filename
} as const;

export const db = new Database(filename);

export function initializeDatabase(): void {
  const result = migrateDatabase(db);

  if (result.snapshotPath) {
    console.log(
      `Database migrated from v${result.previousVersion} to v${result.version}. ` +
        `Pre-migration snapshot: ${result.snapshotPath}`
    );
  }
}

initializeDatabase();
