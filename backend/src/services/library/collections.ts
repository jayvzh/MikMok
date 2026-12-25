import { randomUUID } from "node:crypto";

import { db } from "../../db/index.js";
import { AppError } from "../../utils/http.js";

type CategoryRow = {
  id: string;
  name: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
  video_count: number;
};

type FavoriteFolderRow = {
  id: string;
  name: string;
  created_at: number;
  updated_at: number;
  video_count: number;
};

type Category = {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  videoCount: number;
};

type FavoriteFolder = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  videoCount: number;
};

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, " ").normalize("NFKC").toLocaleLowerCase("zh-CN");
}

function assertName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, " ");

  if (!trimmed) {
    throw new AppError(400, "EMPTY_NAME", "名称不能为空。");
  }

  if (trimmed.length > 60) {
    throw new AppError(400, "NAME_TOO_LONG", "名称不能超过 60 个字符。");
  }

  return trimmed;
}

function normalizeCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    videoCount: row.video_count
  };
}

function normalizeFavoriteFolder(row: FavoriteFolderRow): FavoriteFolder {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    videoCount: row.video_count
  };
}

class UserCollectionsService {
  listCategories(): Category[] {
    const rows = db
      .prepare(
        `
        SELECT
          categories.id,
          categories.name,
          categories.sort_order,
          categories.created_at,
          categories.updated_at,
          COUNT(video_categories.video_id) AS video_count
        FROM categories
        LEFT JOIN video_categories ON video_categories.category_id = categories.id
        GROUP BY categories.id
        ORDER BY categories.sort_order ASC, categories.created_at ASC
        `
      )
      .all() as CategoryRow[];

    return rows.map(normalizeCategory);
  }

  createCategory(name: string): Category {
    const trimmedName = assertName(name);
    const normalizedName = normalizeName(trimmedName);
    const now = Math.floor(Date.now() / 1000);
    const id = randomUUID();

    try {
      db.prepare(
        "INSERT INTO categories (id, name, normalized_name, sort_order, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)"
      ).run(id, trimmedName, normalizedName, now, now);
    } catch {
      throw new AppError(409, "CATEGORY_EXISTS", "已存在同名分类。");
    }

    return { id, name: trimmedName, sortOrder: 0, createdAt: now, updatedAt: now, videoCount: 0 };
  }

  renameCategory(categoryId: string, name: string): Category {
    const category = db.prepare("SELECT id FROM categories WHERE id = ?").get(categoryId) as { id: string } | undefined;

    if (!category) {
      throw new AppError(404, "CATEGORY_NOT_FOUND", "分类不存在。");
    }

    const trimmedName = assertName(name);
    const normalizedName = normalizeName(trimmedName);
    const conflicting = db
      .prepare("SELECT id FROM categories WHERE normalized_name = ? AND id <> ?")
      .get(normalizedName, categoryId) as { id: string } | undefined;

    if (conflicting) {
      throw new AppError(409, "CATEGORY_EXISTS", "已存在同名分类。");
    }

    db.prepare("UPDATE categories SET name = ?, normalized_name = ?, updated_at = ? WHERE id = ?").run(
      trimmedName,
      normalizedName,
      Math.floor(Date.now() / 1000),
      categoryId
    );

    const updated = db.prepare("SELECT * FROM categories WHERE id = ?").get(categoryId) as {
      id: string;
      name: string;
      sort_order: number;
      created_at: number;
      updated_at: number;
    };

    const videoCount = (
      db
        .prepare("SELECT COUNT(*) AS count FROM video_categories WHERE category_id = ?")
        .get(categoryId) as { count: number }
    ).count;

    return normalizeCategory({ ...updated, video_count: videoCount });
  }

  deleteCategory(categoryId: string): void {
    this.requireCategory(categoryId);

    const deleteTransaction = db.transaction((id: string) => {
      db.prepare("DELETE FROM video_categories WHERE category_id = ?").run(id);
      db.prepare("DELETE FROM categories WHERE id = ?").run(id);
    });

    deleteTransaction(categoryId);
  }

  getCategoryById(categoryId: string): { id: string } | undefined {
    return db.prepare("SELECT id FROM categories WHERE id = ?").get(categoryId) as { id: string } | undefined;
  }

  requireCategory(categoryId: string): void {
    if (!this.getCategoryById(categoryId)) {
      throw new AppError(404, "CATEGORY_NOT_FOUND", "分类不存在。");
    }
  }

  getCategoryVideoIds(categoryId: string): string[] {
    const rows = db
      .prepare("SELECT video_id FROM video_categories WHERE category_id = ? ORDER BY created_at ASC")
      .all(categoryId) as Array<{ video_id: string }>;

    return rows.map((row) => row.video_id);
  }

  getVideoCategoryIds(videoId: string): string[] {
    const rows = db
      .prepare("SELECT category_id FROM video_categories WHERE video_id = ? ORDER BY created_at ASC")
      .all(videoId) as Array<{ category_id: string }>;

    return rows.map((row) => row.category_id);
  }

  setVideoCategories(videoId: string, categoryIds: string[]): string[] {
    const uniqueIds = Array.from(new Set(categoryIds));

    for (const categoryId of uniqueIds) {
      this.requireCategory(categoryId);
    }

    const replaceTransaction = db.transaction(() => {
      db.prepare("DELETE FROM video_categories WHERE video_id = ?").run(videoId);

      const insert = db.prepare(
        "INSERT OR IGNORE INTO video_categories (video_id, category_id, created_at) VALUES (?, ?, ?)"
      );
      const now = Math.floor(Date.now() / 1000);

      for (const categoryId of uniqueIds) {
        insert.run(videoId, categoryId, now);
      }
    });

    replaceTransaction();
    return this.getVideoCategoryIds(videoId);
  }

  getVideoCategoriesMap(): Map<string, string[]> {
    const rows = db
      .prepare("SELECT video_id, category_id FROM video_categories ORDER BY created_at ASC")
      .all() as Array<{ video_id: string; category_id: string }>;
    const map = new Map<string, string[]>();

    for (const row of rows) {
      const existing = map.get(row.video_id) ?? [];
      existing.push(row.category_id);
      map.set(row.video_id, existing);
    }

    return map;
  }

  listFavoriteFolders(): FavoriteFolder[] {
    const rows = db
      .prepare(
        `
        SELECT
          favorite_folders.id,
          favorite_folders.name,
          favorite_folders.created_at,
          favorite_folders.updated_at,
          COUNT(favorite_folder_items.video_id) AS video_count
        FROM favorite_folders
        LEFT JOIN favorite_folder_items ON favorite_folder_items.folder_id = favorite_folders.id
        GROUP BY favorite_folders.id
        ORDER BY favorite_folders.created_at ASC
        `
      )
      .all() as FavoriteFolderRow[];

    return rows.map(normalizeFavoriteFolder);
  }

  createFavoriteFolder(name: string): FavoriteFolder {
    const trimmedName = assertName(name);
    const normalizedName = normalizeName(trimmedName);
    const now = Math.floor(Date.now() / 1000);
    const id = randomUUID();

    try {
      db.prepare("INSERT INTO favorite_folders (id, name, normalized_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
        id,
        trimmedName,
        normalizedName,
        now,
        now
      );
    } catch {
      throw new AppError(409, "FOLDER_EXISTS", "已存在同名收藏夹。");
    }

    return { id, name: trimmedName, createdAt: now, updatedAt: now, videoCount: 0 };
  }

  requireFavoriteFolder(folderId: string): { id: string; name: string } {
    const folder = db.prepare("SELECT id, name FROM favorite_folders WHERE id = ?").get(folderId) as
      | { id: string; name: string }
      | undefined;

    if (!folder) {
      throw new AppError(404, "FOLDER_NOT_FOUND", "收藏夹不存在。");
    }

    return folder;
  }

  renameFavoriteFolder(folderId: string, name: string): FavoriteFolder {
    this.requireFavoriteFolder(folderId);
    const trimmedName = assertName(name);
    const normalizedName = normalizeName(trimmedName);
    const conflicting = db
      .prepare("SELECT id FROM favorite_folders WHERE normalized_name = ? AND id <> ?")
      .get(normalizedName, folderId) as { id: string } | undefined;

    if (conflicting) {
      throw new AppError(409, "FOLDER_EXISTS", "已存在同名收藏夹。");
    }

    db.prepare("UPDATE favorite_folders SET name = ?, normalized_name = ?, updated_at = ? WHERE id = ?").run(
      trimmedName,
      normalizedName,
      Math.floor(Date.now() / 1000),
      folderId
    );

    return this.listFavoriteFolders().find((folder) => folder.id === folderId)!;
  }

  deleteFavoriteFolder(folderId: string): void {
    this.requireFavoriteFolder(folderId);

    const deleteTransaction = db.transaction((id: string) => {
      db.prepare("DELETE FROM favorite_folder_items WHERE folder_id = ?").run(id);
      db.prepare("DELETE FROM favorite_folders WHERE id = ?").run(id);
    });

    deleteTransaction(folderId);
  }

  addFavoriteFolderItem(folderId: string, videoId: string): void {
    this.requireFavoriteFolder(folderId);

    db.prepare("INSERT OR IGNORE INTO favorite_folder_items (folder_id, video_id, created_at) VALUES (?, ?, ?)").run(
      folderId,
      videoId,
      Math.floor(Date.now() / 1000)
    );
    db.prepare("UPDATE favorite_folders SET updated_at = ? WHERE id = ?").run(
      Math.floor(Date.now() / 1000),
      folderId
    );
  }

  removeFavoriteFolderItem(folderId: string, videoId: string): void {
    this.requireFavoriteFolder(folderId);

    db.prepare("DELETE FROM favorite_folder_items WHERE folder_id = ? AND video_id = ?").run(folderId, videoId);
    db.prepare("UPDATE favorite_folders SET updated_at = ? WHERE id = ?").run(
      Math.floor(Date.now() / 1000),
      folderId
    );
  }

  getFavoriteFolderVideoIds(folderId: string): string[] {
    const rows = db
      .prepare("SELECT video_id FROM favorite_folder_items WHERE folder_id = ? ORDER BY created_at ASC")
      .all(folderId) as Array<{ video_id: string }>;

    return rows.map((row) => row.video_id);
  }

  getFavoriteFolderIdsMap(): Map<string, string[]> {
    const rows = db
      .prepare("SELECT folder_id, video_id FROM favorite_folder_items ORDER BY created_at ASC")
      .all() as Array<{ folder_id: string; video_id: string }>;
    const map = new Map<string, string[]>();

    for (const row of rows) {
      const existing = map.get(row.video_id) ?? [];
      existing.push(row.folder_id);
      map.set(row.video_id, existing);
    }

    return map;
  }
}

export const userCollectionsService = new UserCollectionsService();

export type { Category, FavoriteFolder };
