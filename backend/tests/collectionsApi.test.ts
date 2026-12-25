import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";

import express from "express";

import type { RemoteFeedVideo } from "../src/services/integrations/mytubeAdapter.js";
import type { LibraryVideo } from "../src/services/library/mediaLibrary.js";

const temporaryDirectory = mkdtempSync(path.join(tmpdir(), "mikmok-collections-"));
process.env.NODE_ENV = "test";
process.env.MIKMOK_DB_PATH = path.join(temporaryDirectory, "mikmok.db");
process.env.MIKMOK_UPLOADS_DIR = path.join(temporaryDirectory, "uploads");

const { db } = await import("../src/db/index.js");
const { myTubeAdapterService } = await import("../src/services/integrations/mytubeAdapter.js");
const { mediaLibraryService } = await import("../src/services/library/mediaLibrary.js");
const { videosRouter } = await import("../src/routes/videos.js");
const { categoriesRouter, favoriteFoldersRouter } = await import("../src/routes/collections.js");
const { preferencesRouter } = await import("../src/routes/preferences.js");

after(() => {
  if (db.open) {
    db.close();
  }

  rmSync(temporaryDirectory, { recursive: true, force: true });
});

const localVideos: LibraryVideo[] = [
  {
    audioCodec: "aac",
    container: "mp4",
    durationSeconds: 12,
    extension: ".mp4",
    fps: 30,
    folderId: "folder-1",
    folderName: "本地目录",
    folderPath: "/media/local",
    height: 1080,
    id: "video-a",
    mimeType: "video/mp4",
    playbackPath: null,
    playbackStatus: "direct",
    sourceMtimeMs: 100_000,
    sourceName: "a.mp4",
    sourcePath: "/media/local/a.mp4",
    sourceSize: 1024,
    thumbnailPath: null,
    thumbnailSmPath: null,
    title: "视频A",
    videoCodec: "h264",
    width: 1920
  },
  {
    audioCodec: "aac",
    container: "mp4",
    durationSeconds: 22,
    extension: ".mp4",
    fps: 30,
    folderId: "folder-1",
    folderName: "本地目录",
    folderPath: "/media/local",
    height: 1080,
    id: "video-b",
    mimeType: "video/mp4",
    playbackPath: null,
    playbackStatus: "direct",
    sourceMtimeMs: 90_000,
    sourceName: "b.mp4",
    sourcePath: "/media/local/b.mp4",
    sourceSize: 1024,
    thumbnailPath: null,
    thumbnailSmPath: null,
    title: "视频B",
    videoCodec: "h264",
    width: 1920
  }
];

const remoteVideos: RemoteFeedVideo[] = [
  {
    author: null,
    collections: [],
    durationSeconds: 30,
    folderId: "mytube:source-1",
    folderName: "MyTube",
    height: 720,
    id: "mytube:source-1:video-1",
    mimeType: "video/mp4",
    playbackStatus: "remote",
    remoteSourceId: "source-1",
    remoteVideoId: "video-1",
    sourceName: "remote.mp4",
    sourceSize: 2048,
    sourceType: "mytube",
    streamUrl: "/stream/mytube%3Asource-1%3Avideo-1",
    thumbnailSmUrl: null,
    title: "远程视频",
    updatedAt: 200,
    width: 1280
  }
];

async function startServer(t: TestContext): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use("/api/videos", videosRouter);
  app.use("/api/categories", categoriesRouter);
  app.use("/api/favorite-folders", favoriteFoldersRouter);
  app.use("/api/preferences", preferencesRouter);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

function installFeedMocks(t: TestContext): void {
  t.mock.method(mediaLibraryService, "listVideos", async () => localVideos);
  t.mock.method(mediaLibraryService, "findVideoById", async (videoId: string) => {
    return localVideos.find((video) => video.id === videoId) ?? null;
  });
  t.mock.method(myTubeAdapterService, "listFeedVideos", async () => remoteVideos);
}

type CategoryPayload = {
  id: string;
  name: string;
  videoCount: number;
};

test("categories lifecycle: create, list, rename, delete", async (t) => {
  const baseUrl = await startServer(t);

  const createResponse = await fetch(`${baseUrl}/api/categories`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "  旅行  " })
  });
  assert.equal(createResponse.status, 201);
  const created = (await createResponse.json()) as { data: CategoryPayload };
  assert.equal(created.data.name, "旅行");

  const duplicateResponse = await fetch(`${baseUrl}/api/categories`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "旅行" })
  });
  assert.equal(duplicateResponse.status, 409);

  const renameResponse = await fetch(`${baseUrl}/api/categories/${created.data.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "旅行2024" })
  });
  assert.equal(renameResponse.status, 200);

  const deleteResponse = await fetch(`${baseUrl}/api/categories/${created.data.id}`, { method: "DELETE" });
  assert.equal(deleteResponse.status, 200);

  const listResponse = await fetch(`${baseUrl}/api/categories`);
  const listPayload = (await listResponse.json()) as { data: CategoryPayload[] };
  assert.equal(listPayload.data.length, 0);
});

test("video categories replace membership and feed category filter matches", async (t) => {
  installFeedMocks(t);
  const baseUrl = await startServer(t);

  const categoryResponse = await fetch(`${baseUrl}/api/categories`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "精选" })
  });
  const category = (await categoryResponse.json()) as { data: CategoryPayload };

  const putResponse = await fetch(`${baseUrl}/api/videos/local%3Avideo-a/categories`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categoryIds: [category.data.id] })
  });
  const putPayload = (await putResponse.json()) as { data: { categoryIds: string[] } };
  assert.equal(putResponse.status, 200);
  assert.deepEqual(putPayload.data.categoryIds, [category.data.id]);

  const listResponse = await fetch(`${baseUrl}/api/categories`);
  const listPayload = (await listResponse.json()) as { data: CategoryPayload[] };
  assert.equal(listPayload.data[0]?.videoCount, 1);

  const feedResponse = await fetch(`${baseUrl}/api/videos/feed?filter=${encodeURIComponent(`category:${category.data.id}`)}`);
  const feedPayload = (await feedResponse.json()) as {
    data: Array<{ id: string; categoryIds: string[] }>;
    meta: { total: number };
  };
  assert.deepEqual(feedPayload.data.map((video) => video.id), ["local:video-a"]);
  assert.deepEqual(feedPayload.data[0]?.categoryIds, [category.data.id]);
  assert.equal(feedPayload.meta.total, 1);
});

test("favorite folders lifecycle keeps items independent of favorites", async (t) => {
  installFeedMocks(t);
  const baseUrl = await startServer(t);

  const createResponse = await fetch(`${baseUrl}/api/favorite-folders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "周末看" })
  });
  assert.equal(createResponse.status, 201);
  const folder = (await createResponse.json()) as { data: { id: string; name: string } };

  const addResponse = await fetch(
    `${baseUrl}/api/favorite-folders/${folder.data.id}/items/${encodeURIComponent("mytube:source-1:video-1")}`,
    { method: "PUT" }
  );
  assert.equal(addResponse.status, 200);

  const feedResponse = await fetch(`${baseUrl}/api/videos/feed?filter=${encodeURIComponent(`folder:${folder.data.id}`)}`);
  const feedPayload = (await feedResponse.json()) as {
    data: Array<{ id: string; favoriteFolderIds: string[] }>;
    meta: { total: number };
  };
  assert.deepEqual(feedPayload.data.map((video) => video.id), ["mytube:source-1:video-1"]);
  assert.deepEqual(feedPayload.data[0]?.favoriteFolderIds, [folder.data.id]);

  const removeResponse = await fetch(
    `${baseUrl}/api/favorite-folders/${folder.data.id}/items/${encodeURIComponent("mytube:source-1:video-1")}`,
    { method: "DELETE" }
  );
  assert.equal(removeResponse.status, 200);

  const emptyFeedResponse = await fetch(`${baseUrl}/api/videos/feed?filter=${encodeURIComponent(`folder:${folder.data.id}`)}`);
  const emptyFeedPayload = (await emptyFeedResponse.json()) as { data: unknown[]; meta: { total: number } };
  assert.equal(emptyFeedPayload.meta.total, 0);

  const deleteResponse = await fetch(`${baseUrl}/api/favorite-folders/${folder.data.id}`, { method: "DELETE" });
  assert.equal(deleteResponse.status, 200);
});

test("feed favorites filter uses existing preferences-based favoriteVideoIds", async (t) => {
  installFeedMocks(t);
  const baseUrl = await startServer(t);

  const patchResponse = await fetch(`${baseUrl}/api/preferences`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ favoriteVideoIds: ["local:video-b"] })
  });
  assert.equal(patchResponse.status, 200);

  const feedResponse = await fetch(`${baseUrl}/api/videos/feed?filter=favorites`);
  const feedPayload = (await feedResponse.json()) as { data: Array<{ id: string }>; meta: { total: number } };
  assert.deepEqual(feedPayload.data.map((video) => video.id), ["local:video-b"]);
  assert.equal(feedPayload.meta.total, 1);
});

test("feed pagination returns pages with cursor and no duplicates", async (t) => {
  installFeedMocks(t);
  const baseUrl = await startServer(t);

  const firstResponse = await fetch(`${baseUrl}/api/videos/feed?limit=2`);
  const firstPayload = (await firstResponse.json()) as {
    data: Array<{ id: string }>;
    meta: { hasMore: boolean; nextCursor: number | null; total: number };
  };
  assert.equal(firstPayload.data.length, 2);
  assert.equal(firstPayload.meta.total, 3);
  assert.equal(firstPayload.meta.hasMore, true);
  assert.equal(firstPayload.meta.nextCursor, 2);

  const secondResponse = await fetch(`${baseUrl}/api/videos/feed?limit=2&cursor=${firstPayload.meta.nextCursor}`);
  const secondPayload = (await secondResponse.json()) as {
    data: Array<{ id: string }>;
    meta: { hasMore: boolean; nextCursor: number | null; total: number };
  };
  assert.equal(secondPayload.data.length, 1);
  assert.equal(secondPayload.meta.hasMore, false);
  assert.equal(secondPayload.meta.nextCursor, null);

  const seenIds = new Set([...firstPayload.data, ...secondPayload.data].map((video) => video.id));
  assert.equal(seenIds.size, 3);
});
