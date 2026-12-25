import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";

import express from "express";

import type { RemoteFeedVideo } from "../src/services/integrations/mytubeAdapter.js";
import type { LibraryVideo } from "../src/services/library/mediaLibrary.js";

const temporaryDirectory = mkdtempSync(path.join(tmpdir(), "mikmok-feed-"));
process.env.NODE_ENV = "test";
process.env.MIKMOK_DB_PATH = path.join(temporaryDirectory, "mikmok.db");
process.env.MIKMOK_UPLOADS_DIR = path.join(temporaryDirectory, "uploads");

const { db } = await import("../src/db/index.js");
const { myTubeAdapterService } = await import("../src/services/integrations/mytubeAdapter.js");
const { mediaLibraryService } = await import("../src/services/library/mediaLibrary.js");
const { videosRouter } = await import("../src/routes/videos.js");

after(() => {
  if (db.open) {
    db.close();
  }

  rmSync(temporaryDirectory, { recursive: true, force: true });
});

function createLocalVideo(): LibraryVideo {
  return {
    audioCodec: "aac",
    container: "mp4",
    durationSeconds: 12,
    extension: ".mp4",
    fps: 30,
    folderId: "folder-1",
    folderName: "本地目录",
    folderPath: "/media/local",
    height: 1080,
    id: "abc123",
    mimeType: "video/mp4",
    playbackPath: null,
    playbackStatus: "direct",
    sourceMtimeMs: 100_000,
    sourceName: "local.mp4",
    sourcePath: "/media/local/local.mp4",
    sourceSize: 1024,
    thumbnailPath: null,
    thumbnailSmPath: null,
    title: "本地视频",
    videoCodec: "h264",
    width: 1920
  };
}

function createRemoteVideo(): RemoteFeedVideo {
  return {
    author: null,
    collections: [],
    durationSeconds: 20,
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
  };
}

async function startFeedServer(t: TestContext): Promise<string> {
  const app = express();
  app.use("/api/videos", videosRouter);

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
  return `http://127.0.0.1:${address.port}/api/videos/feed`;
}

test("feed merges local and MyTube videos with explicit source types", async (t) => {
  t.mock.method(mediaLibraryService, "listVideos", async () => [createLocalVideo()]);
  t.mock.method(myTubeAdapterService, "listFeedVideos", async () => [createRemoteVideo()]);

  const response = await fetch(await startFeedServer(t));
  const payload = (await response.json()) as {
    data: Array<{
      id: string;
      remoteSourceId: string | null;
      remoteVideoId: string | null;
      sourceType: string;
      streamUrl: string;
    }>;
    meta: { total: number };
  };

  assert.equal(response.status, 200);
  assert.equal(payload.meta.total, 2);
  assert.deepEqual(
    payload.data.map((video) => [video.id, video.sourceType]),
    [
      ["mytube:source-1:video-1", "mytube"],
      ["local:abc123", "local"]
    ]
  );
  assert.equal(payload.data[0]?.streamUrl, "/stream/mytube%3Asource-1%3Avideo-1");
  assert.equal(payload.data[0]?.remoteSourceId, "source-1");
  assert.equal(payload.data[0]?.remoteVideoId, "video-1");
  assert.equal(payload.data[1]?.streamUrl, "/stream/local%3Aabc123");
  assert.equal(payload.data[1]?.remoteSourceId, null);
  assert.equal(payload.data[1]?.remoteVideoId, null);
});

test("feed keeps local videos available when MyTube is unavailable", async (t) => {
  t.mock.method(mediaLibraryService, "listVideos", async () => [createLocalVideo()]);
  t.mock.method(myTubeAdapterService, "listFeedVideos", async () => {
    throw new Error("MyTube offline");
  });
  t.mock.method(console, "error", () => undefined);

  const response = await fetch(await startFeedServer(t));
  const payload = (await response.json()) as {
    data: Array<{ id: string; sourceType: string }>;
    meta: { total: number };
  };

  assert.equal(response.status, 200);
  assert.equal(payload.meta.total, 1);
  assert.deepEqual(payload.data.map((video) => [video.id, video.sourceType]), [["local:abc123", "local"]]);
});
