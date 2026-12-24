# MikMok Phase 2 开发计划（待审阅）

> 状态：草案 v1
> 输入：`documents/roadmap.md`（项目总体开发路线，Phase 2 范围以其 Phase 2 章节为准）、`documents/mydouyin-reference-analysis.md`（技术借鉴分析）、现有代码与既有设计文档（`documents/legacy/`）
> 约束：本文件只做规划，不包含任何代码改动；所有结论均以仓库当前实现为准，已逐文件核对。

---

## 0. 一页速览

### 0.1 Phase 2 要解决的四件事

1. **内容组织**：分类（自动 + 手动）、喜爱、收藏夹、标签、搜索、历史，形成完整的个人内容闭环。
2. **播放体验**：分类 Feed、双击喜爱动画、纯净模式、画面缩放、前后预加载、播放器状态机。
3. **数据健壮性**：重扫不再摧毁用户数据；进度上报可靠；历史可见可删。
4. **资源库运维**：增量扫描、任务恢复、缓存清理、数据备份导入导出。

### 0.2 关键架构动作（先做，后续 Sprint 全部受益）

| 编号 | 动作 | 原因 |
|------|------|------|
| A1 | 用户数据与扫描结果**分表存储**，主键统一用 canonical id（`local:<sha1>` / `mytube:<source>:<id>`），**不建指向 `videos` 的外键** | 当前 `replaceFolderVideos` 每次扫描 `DELETE` + 整批 `INSERT`，用户数据挂在 `videos` 行或级联子表上必然丢失 |
| A2 | 扫描由 delete+insert 改为 **upsert + `missing_at` 软标记** | 保住分类/喜爱/收藏/进度/缩略图关联；支撑增量扫描 |
| A3 | Feed 查询统一为 **`filter` + 可选游标**，详情/列表都返回进度、喜爱、收藏、分类 | 分类 Feed、收藏夹 Feed、历史 Feed 共用一套接口 |
| A4 | 播放器从 `Feed.tsx` 抽出 `useFeedPlayback`（阶段状态机 + 代数 + 错误重试 + 显式 unload） | `Feed.tsx` 已 1786 行，不抽 hook 无法安全叠加双击/长按/纯净/缩放 |
| A5 | 新增 `db/migrations.ts`，用 `PRAGMA user_version` 做版本化迁移 | 现状只有 `CREATE TABLE IF NOT EXISTS` + `ensureColumn`，无法承载多张新表与数据回填 |

### 0.3 待拍板决策

共 15 条，集中在 [§11](#11-待拍板决策)，每条都给了推荐项；确认后即可进入实施。

---

## 1. 目标与边界

### 1.1 Phase 2 目标（对齐 `documents/roadmap.md`）

| Sprint | 主题 | 交付结果 |
|--------|------|----------|
| S1 | 分类系统 | 多对多分类、按目录自动分类、手动分类、未分类视图；重扫不丢分类 |
| S2 | 分类 Feed + 播放体验 | 分类 Feed、上下滑动体验、双击喜爱动画、纯净模式、Fit/Fill/Stretch/Zoom、前后预加载、播放器状态优化 |
| S3 | 喜爱 + 收藏 | 喜爱列表、自定义收藏夹、播放器收藏操作、收藏夹独立 Feed |
| S4 | 搜索 + 历史 | 搜索、标签、最近观看、播放位置恢复 |
| S5 | 资源库维护 | 增量扫描、任务恢复、缓存管理、数据备份 |

### 1.2 明确的非目标（Phase 2 不做）

- 不引入原生播放器/解码链路、HLS、DASH、代理分块缓存（见分析文档 §9.3）。
- 不做伴侣服务、配对、多实例同步、WebDAV 云备份（Phase 3）。
- 不做评论、弹幕、关注、分享、直播、推荐算法。
- 不复制 MyDouyin 源码；仅按其交互规则与调度策略在 TS/React 中重写。
- 不重构现有鉴权、MyTube 远程源接入链路（仅在其上追加筛选与详情字段）。

### 1.3 完成定义（DoD）

每个 Sprint 结束需同时满足：

1. `npm run typecheck` 与 `npm run build` 通过。
2. 新增/变更 API 已同步到 `documents/legacy/api-endpoints.md`。
3. 表结构与阶段范围已同步到 `documents/legacy/system-design.md`。
4. 手工验收清单（见 §9.2）逐项通过。
5. **数据不丢失**：对同一目录执行两次扫描后，分类/喜爱/收藏/历史/进度保持不变。

---

## 2. 现状基线（已核对）

### 2.1 后端

| 能力 | 现状 | 位置 |
|------|------|------|
| 建表方式 | `CREATE TABLE IF NOT EXISTS` + `ensureColumn`，无版本号、无迁移脚本 | `backend/src/db/index.ts` |
| 扫描入库 | 扫描 → `mediaProcessor` 处理 → `replaceFolderVideos`（**先删整目录再插入**） | `backend/src/services/library/mountedFolders.ts`、`videoIndex.ts` |
| 增量能力 | `mediaProcessor.processScannedVideo` 按 `sourcePath + mtime + size` 复用已有元数据与缩略图；但仍需全目录 stat | `backend/src/services/media/mediaProcessor.ts` |
| Feed | `/api/videos/feed` 本地全量 + 远程全量合并排序，`meta.hasMore=false`，无过滤参数 | `backend/src/routes/videos.ts` |
| 进度 | `markPlay` 自增次数；`reportProgress` **不更新** `last_played_at` | `backend/src/services/library/playbackState.ts` |
| 任务 | 仅 `transcode` 一种；启动时 `running → queued`；扫描任务**不落库**（仅内存 `activeScans`） | `jobService.ts`、`jobWorker.ts`、`mountedFolders.ts` |
| 缩略图 | 双尺寸 JPG，`sendFile` 默认缓存头（`max-age=0`） | `videos.ts`、`thumbnailService.ts` |
| 流播放 | Range + ETag + `Cache-Control: private, max-age=120`，无 HEAD | `routes/stream.ts` |
| 偏好 | `app_state` 键值；`favoriteVideoIds` 整数组覆盖写 | `preferencesService.ts`、`routes/preferences.ts` |

### 2.2 前端

| 能力 | 现状 | 位置 |
|------|------|------|
| Feed 舞台 | 三卡 keyed 渲染；列表 1–2 条时 key 退化为 `prev-<id>/current-<id>`（会导致 `<video>` 重建） | `Feed.tsx` L478–505 |
| 手势 | 位移阈值 72px，220ms 后切换索引，360ms 节流，无速度判定 | `Feed.tsx` L549–562、L785–938 |
| 预加载 | next 700ms 后 `preload=auto`；详情只等当前卡激活后才请求；i+2 无预热 | `Feed.tsx` L718–748、L507–547 |
| 点击 | 控制栏隐藏时首击只显示控制栏；无双击、无长按 | `Feed.tsx` L1413–1449 |
| 收藏 | 前端数组 + `PATCH /preferences` 整数组覆盖；收藏页拉全量 Feed 再过滤 | `uiStore.ts`、`Favorites.tsx` |
| 画面 | 固定 `object-fit: cover` | `frontend/src/styles/global.css` |
| 导航 | 底部 4 项：推荐 / 收藏 / 文件夹 / 设置 | `BottomNav.tsx` |
| API 客户端 | 已支持 `init.signal`（`RequestInit` 透传），但**只返回 `data`，丢弃 `meta`** | `frontend/src/api/client.ts` |
| 类型 | `FeedVideo` 在 `Feed.tsx` 与 `uiStore.ts` 各定义一份 | — |

### 2.3 Sprint 与缺口的对应

| Sprint 需求 | 当前缺口 | 依赖的基础动作 |
|-------------|----------|----------------|
| 分类（多对多 / 自动 / 手动 / 未分类） | 无表、无接口、无 UI | A1、A2、A5 |
| 分类 Feed | Feed 无 filter | A3 |
| 双击喜爱 / 纯净 / 缩放 | 无手势状态机、无偏好字段 | A4、偏好扩展 |
| 前后预加载、状态优化 | 详情不预取、无错误重试、无显式 unload | A4 |
| 喜爱列表 / 收藏夹 / 收藏夹 Feed | 只有前端数组收藏 | A1、A3 |
| 搜索 / 标签 / 历史 | 无接口、无页面；历史表缺失 | A1、A3 |
| 增量扫描 / 任务恢复 | 扫描全量重建、扫描不落库 | A2、A5 |
| 缓存管理 / 备份 | 无维护接口、无导出导入 | — |

---

## 3. 总体技术策略

### A1 用户数据与扫描数据分离

- 所有用户态数据（分类、喜爱、收藏夹、历史）以 **canonical id** 为主键独立成表，**不设指向 `videos` 的外键**，避免 `mounted_folders`/`videos` 的 `ON DELETE CASCADE` 连带清空。
- 好处：远程 MyTube 视频只能存用户数据，本地视频重扫后 id 稳定（`sha1(sourcePath)`），删挂载目录也不会丢用户数据（列表展示为"来源不可用"）。
- `videos` 仍保留原有外键（`folder_id → mounted_folders`），只承载扫描结果，不改语义。

### A2 扫描改 upsert + `missing_at`

- 新流程：`collectVideosFromDirectory` 产出 → 与库内同 `folder_id` 记录按 `source_path` 对齐 → 分类为 **新增 / 变更 / 未变 / 缺失**。
- 新增：完整处理（探测、缩略图、转码判定）。
- 变更（mtime 或 size 变化）：重新处理，清旧缩略图、旧转码产物，`playback_status` 重算。
- 未变：只更新 `indexed_at`，不重复探测。
- 缺失：写 `missing_at = now`，不删除行，不删除用户数据；文件恢复后清空 `missing_at`。
- Feed 与文件夹列表默认排除 `missing_at IS NOT NULL`。
- 事务内完成，保证扫描中断不会留下半套数据。

### A3 统一 Feed 查询

`GET /api/videos/feed` 扩展为单一入口：

```text
filter=all | liked | favorite | favorite-folder:<id> | history | uncategorized | category:<id> | folder:<id> | tag:<id>
cursor=<opaque>        （可选）
limit=<1..100>         （默认见决策 D6）
```

返回 `meta: { hasMore, nextCursor, filter, total? }`。分类 Feed、收藏夹 Feed、历史 Feed、搜索结果"开始刷播"全部复用同一接口与同一套前端加载逻辑。

### A4 播放器状态机抽 hook

新建 `frontend/src/hooks/useFeedPlayback.ts`，职责边界：

- 阶段枚举：`idle | loading | playing | paused | buffering | recovering | failed`。
- `generation` 自增：切卡/切筛选即递增，异步回调按代数丢弃。
- `ended` 只触发一次；错误进入 `failed` 并暴露 `retry()`；切卡时 `AbortController.abort()` 中止详情请求。
- `visibilitychange` 暂停 + 触发进度 flush。
- 媒体加载事件（`loadstart/loadedmetadata/canplay/playing`）重套倍速。
- **不负责**：列表加载、手势、UI 渲染、列表分页（留在 `Feed.tsx` 或其子 hook）。

后续 Sprint 2 的双击/长按/纯净/缩放都挂在 hook 暴露的状态之上，避免反复改点击状态机。

### A5 版本化迁移

- 新增 `backend/src/db/migrations.ts`：`PRAGMA user_version` + 有序迁移数组，每个迁移为事务内执行，包含建表、加列、数据回填。
- `initializeDatabase()` 末尾调用 `runMigrations()`；`ensureColumn` 保留给纯加列场景。
- 迁移必须可重复执行（幂等），且不允许破坏已有数据；每次升级前自动把 `mikmok.db` 复制为 `mikmok.db.bak-<user_version>`（保留最近 2 份）。

### A6 偏好集中在服务端

新增偏好字段统一放 `preferencesService` + `app_state`（`preferences.*` 键），由 `PATCH /api/preferences` 增量更新：

```text
pureMode            boolean    纯净模式常开
videoScale          string     auto | fit | fill | stretch | zoom-1.25 | zoom-1.5 | zoom-1.75 | zoom-2
doubleTapLike       boolean    双击喜爱开关
pauseOnHidden       boolean    切后台自动暂停
autoCategory        boolean    目录自动分类开关
favoriteDefaultFolderId string 默认收藏夹 id
```

`localStorage` 只保留"首屏前临时状态"，不再作为偏好真源（现有 `uiStore` 的 legacy 迁移逻辑保留一个版本后移除）。

### A7 任务统一进 `jobs`

- `jobService` 的 `JobType` 扩为 `transcode | scan`。
- 扫描任务落库（`related_entity_type='folder'`），`jobWorker` 处理 `scan` 类型并写入进度（已扫描文件数 / 命中数）。
- 启动时 `running → queued` 的逻辑保留（已在 `initializeDatabase` 中），补充：把所有 `playback_status='processing'` 但没有活跃任务的视频回退为 `needs_transcode`，避免僵尸状态。
- 去重：同一文件夹已有 `queued/running` 扫描任务则复用（对齐 `findActiveJob`）。

### A8 远程视频边界

- 远程 MyTube 视频**可以**被分类、喜爱、收藏、进历史（按 canonical id）。
- 搜索、历史快照的展示依赖本地快照字段（标题、时长、来源名），远程源被删除后仍可展示并标注"来源不可用"。
- 不向 MyTube 回写任何用户数据。

---

## 4. 数据模型

### 4.1 迁移序列

| 版本 | 内容 | 所属 Sprint |
|------|------|-------------|
| v1 | `videos` 增加 `relative_dir`、`missing_at`；相关索引 | S1 |
| v2 | `categories`、`video_categories` | S1 |
| v3 | `video_likes` | S2（双击喜爱需持久化） |
| v4 | `favorite_folders`、`favorite_folder_items`；建立默认收藏夹；回填 `preferences.favorite_video_ids` | S3 |
| v5 | `watch_history`；从 `playback_state` 回填 | S4 |
| v6 | `tags`、`video_tags`（仅当决策 D2 选择"标签独立"） | S4 |

### 4.2 DDL

```sql
-- v1
ALTER TABLE videos ADD COLUMN relative_dir TEXT;      -- 相对挂载根的目录，如 "旅行/2024"
ALTER TABLE videos ADD COLUMN missing_at INTEGER;     -- 缺失时间戳（秒），NULL 表示存在
CREATE INDEX IF NOT EXISTS idx_videos_folder_missing
  ON videos(folder_id, missing_at);

-- v2
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL DEFAULT 'manual',   -- manual | directory
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS video_categories (
  video_id TEXT NOT NULL,                  -- canonical id，无外键
  category_id TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'manual',   -- auto（目录推导）| manual（用户操作）
  created_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_video_categories_category
  ON video_categories(category_id, video_id);

-- v3
CREATE TABLE IF NOT EXISTS video_likes (
  video_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- v4
CREATE TABLE IF NOT EXISTS favorite_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS favorite_folder_items (
  folder_id TEXT NOT NULL,
  video_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (folder_id, video_id)
);

CREATE INDEX IF NOT EXISTS idx_favorite_items_video
  ON favorite_folder_items(video_id, created_at DESC);

-- v5
CREATE TABLE IF NOT EXISTS watch_history (
  video_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source_name TEXT,
  folder_id TEXT,
  folder_name TEXT,
  source_kind TEXT NOT NULL,               -- local | mytube
  duration_seconds REAL,
  resume_position_seconds REAL NOT NULL DEFAULT 0,
  play_count INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  first_watched_at INTEGER NOT NULL,
  last_watched_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watch_history_last_watched
  ON watch_history(last_watched_at DESC);

-- v6（条件性，取决于决策 D2）
CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS video_tags (
  video_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, tag_id)
);
```

### 4.3 引用规则

| 规则 | 说明 |
|------|------|
| 用户数据主键 | `local:<sha1>` / `mytube:<sourceId>:<videoId>`，与现有 `videoIds.ts` 一致 |
| 传输字段 | 所有新接口的 `id` 使用 canonical id；前端不感知 `local:` 前缀 |
| 分类归一化 | `name.trim()` + 连续空白折叠 + `NFKC` + `toLocaleLowerCase("zh-CN")` 生成 `normalized_name` |
| 删除分类 | 事务内 `DELETE FROM video_categories WHERE category_id = ?` 后再删分类 |
| 删除收藏夹 | 默认收藏夹不可删除；其他删除时连带条目 |
| 历史删除 | 删除历史行时同时清空该视频的 `playback_state.resume_position_seconds`，避免"历史已删但仍从原位置续播"（见决策 D10） |

### 4.4 回填与兼容

- v4 回填：读 `app_state['preferences.favorite_video_ids']`，逐条写入默认收藏夹；**保留原键一个版本**（只读兼容），下一版本移除。
- v5 回填：`SELECT * FROM playback_state WHERE last_played_at IS NOT NULL`，对本地视频 JOIN `videos` 取标题/文件夹；远程视频标题允许为 `NULL → "远程视频"`，`source_name` 为空，展示时按 id 兜底。
- v1 的 `relative_dir` 对存量数据为 `NULL`：由下一次扫描补齐；提供"重建分类"操作（扫描后按目录重新派生 auto 分类）。

---

## 5. API 契约

### 5.1 新增接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/categories` | 分类列表，含 `videoCount`、`origin`、`sortOrder` |
| POST | `/api/categories` | 新建（`{ name }`），重名返回 409 |
| PATCH | `/api/categories/:id` | 改名 / 调整排序 |
| DELETE | `/api/categories/:id` | 删除并清理归类 |
| PUT | `/api/videos/:id/categories` | 全量替换某视频的分类 `{ categoryIds }` |
| POST/DELETE | `/api/videos/:id/like` | 喜爱（幂等） |
| GET | `/api/likes` | 喜爱列表（分页） |
| GET/POST | `/api/favorite-folders` | 收藏夹列表 / 新建 |
| PATCH/DELETE | `/api/favorite-folders/:id` | 改名 / 删除（默认夹不可删） |
| PUT/DELETE | `/api/favorite-folders/:id/items/:videoId` | 加入 / 移出收藏夹（幂等） |
| GET | `/api/favorite-folders/:id/videos` | 收藏夹内容（分页，含进度与元数据） |
| GET | `/api/history` | 历史列表（`cursor`、`limit`），按 `last_watched_at DESC` |
| DELETE | `/api/history/:id` | 删除单条 |
| DELETE | `/api/history` | 清空（需前端二次确认） |
| GET | `/api/search?q=` | 本地搜索（标题、文件名、分类名、文件夹名） |
| GET | `/api/maintenance/storage` | 存储占用与孤儿文件统计 |
| POST | `/api/maintenance/cleanup` | 清理（支持 `dryRun`，`scopes` 白名单） |
| GET | `/api/backup/export` | 导出 JSON 信封 |
| POST | `/api/backup/import` | 导入（支持 `dryRun` 预览） |

### 5.2 变更接口

| 接口 | 变更 |
|------|------|
| `GET /api/videos/feed` | 新增 `filter`、`cursor`、`limit`；`meta` 返回 `hasMore/nextCursor/filter`；每条追加 `liked`、`favoriteFolderIds`、`categories`、`resumePositionSeconds`、`playCount`、`lastPlayedAt`、`relativeDir` |
| `GET /api/videos/:id` | 追加 `liked`、`favoriteFolderIds`、`categories`、`tags`（若启用） |
| `POST /api/videos/:id/play` | 保留；仅在 `positionSeconds >= 2` 或已有时长信息时计数（见决策 D8 细则） |
| `POST /api/videos/:id/progress` | 更新 `last_played_at`；写入历史快照；`completed` 时保留历史行、清零续播位置 |
| `PATCH /api/preferences` | 新增 A6 的偏好字段 |
| `GET /api/videos/:id/thumbnail-sm` | 响应加 `Cache-Control: private, max-age=86400`；前端 URL 追加 `?v=<updatedAt>` |
| `GET /stream/:id` | 显式支持 `HEAD`（只返回头，不创建读流） |
| `GET /api/folders/:id/videos` | 追加分类/喜爱/收藏字段 |
| `GET /api/jobs` | 支持 `type=scan`，前端展示扫描进度 |

### 5.3 兼容策略

- 旧的 `favoriteVideoIds` 请求/返回保留一个版本（读写均兼容），前端切换完成后由后端标记废弃。
- `GET /api/videos/feed` 无参数时行为与当前一致（返回可播放集合）；分页参数为"可选增强"，见决策 D6。
- 新字段一律追加，不重命名、不删除既有字段。

---

## 6. 前端架构

### 6.1 信息架构与路由

| 路由 | 页面 | 变更 |
|------|------|------|
| `/feed` | Feed | 支持 `?filter=` 与 `?video=`；顶部筛选 chips；纯净模式 |
| `/favorites` | 我的 | 改为三 Tab：喜爱 / 收藏 / 收藏夹；分页加载 |
| `/history` | 历史 | 新增（也可从"我的"进入） |
| `/search` | 搜索 | 新增 |
| `/categories` | 分类管理 | 新增（设置页与资料库页均给入口） |
| `/folders`、`/folders/:id` | 文件夹 | 追加分类展示、播放带 filter 上下文 |
| `/settings` | 设置 | 新增"播放偏好""数据维护""分类管理""备份"区块 |

底部导航保持 4 项不变（推荐 / 我的 / 文件夹 / 设置），避免移动端超过 5 项（见决策 D7）。

### 6.2 新增/重构模块

| 文件 | 类型 | 职责 |
|------|------|------|
| `frontend/src/hooks/useFeedPlayback.ts` | 新增 | 播放阶段状态机、代数、错误重试、unload、倍速重套、进度 flush |
| `frontend/src/hooks/useCategories.ts` | 新增 | 分类列表缓存与增删改（供 Feed 与设置页共用） |
| `frontend/src/hooks/useFeedList.ts` | 新增 | Feed 列表加载、filter 切换、游标分页、ID 去重、代数丢弃 |
| `frontend/src/api/client.ts` | 变更 | 增加 `apiRequestWithMeta`（保留 `data + meta`）；其余不变 |
| `frontend/src/api/library.ts` | 新增 | Feed/分类/喜爱/收藏/历史/搜索的类型化请求封装 |
| `frontend/src/types/library.ts` | 新增 | `FeedVideo`、`FeedVideoDetails`、`Category`、`FavoriteFolder` 等统一类型 |
| `frontend/src/components/feed/FeedFilterChips.tsx` | 新增 | 全部 / 未分类 / 各分类切换（纯净模式隐藏） |
| `frontend/src/components/feed/CategorySheet.tsx` | 新增 | 勾选多分类、inline 新建、管理入口 |
| `frontend/src/components/feed/FavoriteSheet.tsx` | 新增 | 加入默认收藏夹 / 选择收藏夹 |
| `frontend/src/components/feed/HeartBurst.tsx` | 新增 | 点击位置红心动画（1–3 个，CSS keyframes） |
| `frontend/src/components/feed/FeedErrorState.tsx` | 新增 | 错误封面 + 文案 + 重试 |
| `frontend/src/pages/Favorites.tsx` | 重写 | 服务端列表 + Tab + 进度条 + 删除 |
| `frontend/src/pages/History.tsx` | 新增 | 历史列表、继续播放、删除、清空 |
| `frontend/src/pages/Search.tsx` | 新增 | 搜索框、结果列表、"刷这一批" |
| `frontend/src/pages/Categories.tsx` | 新增 | 分类管理（新建/改名/排序/删除/计数） |
| `frontend/src/pages/Feed.tsx` | 重构 | 手势速度判定、提前激活、双击/长按、纯净、缩放、预加载、错误态、filter |
| `frontend/src/store/uiStore.ts` | 变更 | 移除 `favoriteIds` 整数组真源；新增 A6 偏好镜像与筛选状态 |
| `frontend/src/pages/Settings.tsx` | 变更 | 播放偏好、数据维护、备份、分类入口 |
| `frontend/src/styles/global.css` | 变更 | 缩放档位、红心动画、纯净模式、筛选 chips、sheet、细进度条、错误态 |

### 6.3 状态分工

| 状态 | 归属 | 持久化 |
|------|------|--------|
| Feed 列表、游标、`hasMore` | `useFeedList`（页面级） | 内存 + `sessionStorage` 首屏快照（可选） |
| 播放阶段、错误、代数 | `useFeedPlayback` | 内存 |
| 喜爱/收藏/分类 | 服务端为准，页面内乐观更新 | SQLite |
| 纯净模式、缩放、双击开关、后台暂停 | `uiStore` + `PATCH /preferences` | 服务端 `app_state` |
| 续播位置 | `playback_state`（服务端）+ `resumePositionByVideoId`（会话内覆盖） | 服务端 |

### 6.4 交互细则（对齐分析文档，落到可验收）

- **单击/双击消歧**：`pointerup` 启动 280ms 定时器；双击取消定时器并触发喜爱；350ms 内连击持续爆心但不再触发暂停。
- **双击只加不减**：取消喜爱通过侧栏按钮或列表操作。
- **长按 2x**：`pointerdown` 350ms 未移动则临时 `2.0x`，`pointerup/cancel`、切卡、暂停、卸载、页面隐藏全部恢复原倍速。
- **切换动画提前激活**：松手即把目标索引写入并提升目标卡 `preload`，220ms 动画结束后只做视觉收尾。
- **纯净模式**：隐藏侧栏、底部导航、信息卡、筛选 chips；底部保留 2px 进度条与低透明度退出按钮；`J` 键与眼睛按钮切换；状态持久化。
- **缩放**：只对 `<video>` 应用 `object-fit`/`transform`，不改舞台容器（否则破坏手势坐标）；默认按 `width>height ? fit : fill`。
- **错误重试**：`failed` 时显示封面 + 原因 + "重试"，重试带 `?retry=n` 绕过坏缓存。
- **预加载**：next 详情进 `detailsCache`（容量 30，LRU）；`i+2` 封面预取并发 ≤2；当前缓冲 `>=5s` 或本地源时才把 next 升为 `preload=auto`。
- **卸载清理**：卡片卸载执行 `pause() + removeAttribute("src") + load()`；进度按 `videoId + position` 1 秒内去重。

---

## 7. Sprint 计划

> 每个任务标注负责人维度（后端 / 前端 / 文档），完成后写入对应验收项。复杂度：低 / 中 / 高。

### Sprint 1：分类系统（含数据地基）

**目标**：分类可自动、可手动、可筛选；重扫不再丢用户数据。

| ID | 任务 | 交付物 | 复杂度 |
|----|------|--------|--------|
| S1-01 | 迁移机制：`PRAGMA user_version` + 迁移数组 + 升级前 DB 备份 | `backend/src/db/migrations.ts`、`db/index.ts` | 中 |
| S1-02 | `videos` 增加 `relative_dir`、`missing_at`；扫描器产出相对目录 | `db/migrations.ts`、`scanner.ts`、`videoIndex.ts` | 低 |
| S1-03 | 扫描改 upsert + 缺失标记（事务、保留 `playback_*`、清理旧缩略图规则） | `videoIndex.ts`、`mountedFolders.ts`、`mediaProcessor.ts` | 高 |
| S1-04 | 分类表与 `video_categories`（含 `origin`） | `db/migrations.ts` | 低 |
| S1-05 | `categoriesService`：CRUD、归一化、排序、计数、改名/删除级联 | `services/library/categoriesService.ts` | 中 |
| S1-06 | 目录自动分类：扫描后按 `relative_dir` 派生分类并 upsert `origin='auto'` | `categoriesService.ts`、`mountedFolders.ts` | 中 |
| S1-07 | 分类路由 | `routes/categories.ts`、`app.ts` | 低 |
| S1-08 | 视频归类接口 `PUT /api/videos/:id/categories` | `routes/videos.ts` | 低 |
| S1-09 | Feed/详情返回 `categories`；支持 `filter=uncategorized`（全量版） | `routes/videos.ts`、`videoIndex.ts` | 中 |
| S1-10 | 前端：统一的 `types/library.ts`、`api/library.ts`、`useCategories` | `frontend/src/types/library.ts` 等 | 低 |
| S1-11 | 前端：分类选择 Sheet（多选 + 新建 + 管理入口），接入 Feed 侧栏与信息卡 pill | `CategorySheet.tsx`、`Feed.tsx` | 中 |
| S1-12 | 前端：分类管理页（新建/改名/排序/删除/计数） | `pages/Categories.tsx`、`App.tsx`、`Settings.tsx` | 中 |
| S1-13 | 前端：文件夹视频页展示分类；"未分类"入口 | `FolderVideos.tsx`、`FolderBrowser.tsx` | 低 |
| S1-14 | 文档：新表 + 分类接口 + 重扫语义 | `documents/legacy/api-endpoints.md`、`documents/legacy/system-design.md` | 低 |

**验收标准**

1. 首次扫描后，每个子目录自动生成同名分类，该目录下视频自动归类（`origin=auto`）。
2. 一个视频可同时属于多个分类；手动增删立即生效且刷新后保持。
3. 对同一目录连续扫描两次：分类、喜爱、收藏、进度、缩略图路径均不变；删除文件后视频从 Feed 消失但分类/进度记录保留，恢复文件后重新出现。
4. `GET /api/videos/feed?filter=uncategorized` 只返回无分类视频；分类计数与实际归属一致。
5. 分类改名后视频归属不变；删除分类后相关视频变为未分类。
6. `PRAGMA user_version` 从 0 升到 2，重启不重复执行迁移。

**风险与缓解**

- S1-03 是最危险改动：先在临时 DB 上用真实 NAS 目录做"扫描两次 + 删除一个文件 + 恢复"验证；迁移前自动备份 DB。
- 自动分类对存量数据为 `NULL`：需提供"重建分类"，且明确自动分类可能再次出现（见决策 D3）。

---

### Sprint 2：分类 Feed + 播放体验

**目标**：分类 Feed 可用；滑动"松手即播"；双击喜爱与纯净模式/缩放落地；播放器状态可预期。

| ID | 任务 | 交付物 | 复杂度 |
|----|------|--------|--------|
| S2-01 | Feed 统一 filter/cursor/limit + `meta`（含 `liked/favoriteFolderIds/categories/resumePositionSeconds` 聚合查询，避免 N+1） | `routes/videos.ts`、`videoIndex.ts`、`db/migrations.ts`(v3 若未做) | 高 |
| S2-02 | 新增 `video_likes` 表与 `POST/DELETE /api/videos/:id/like`（双击喜爱持久化的最小后端） | `migrations.ts`、`routes/videos.ts` | 低 |
| S2-03 | 缩略图长缓存 + 版本参数；`/stream/:id` 支持 `HEAD` | `routes/videos.ts`、`routes/stream.ts` | 低 |
| S2-04 | 前端：`useFeedPlayback` 抽离（阶段、代数、重试、unload、倍速重套、visibilitychange） | `hooks/useFeedPlayback.ts` | 高 |
| S2-05 | 前端：手势速度判定 + 目标卡提前激活 + 修复 <3 条时 key 退化 | `Feed.tsx` | 中 |
| S2-06 | 前端：单击/双击消歧 + 红心动画 + 长按 2x | `Feed.tsx`、`HeartBurst.tsx`、`global.css` | 中 |
| S2-07 | 前端：纯净模式（状态 + 持久化 + 细进度条 + `J` 键 + 眼睛按钮） | `Feed.tsx`、`uiStore.ts`、`global.css` | 中 |
| S2-08 | 前端：画面缩放档位 + 横竖屏默认策略 + 侧栏菜单 | `Feed.tsx`、`global.css`、`Settings.tsx` | 低 |
| S2-09 | 前端：`detailsCache`（LRU 30）+ `i+2` 封面预取（并发 ≤2）+ 缓冲感知升级 next | `hooks/useFeedPlayback.ts`、`api/library.ts` | 中 |
| S2-10 | 前端：错误态 UI + 重试 + 拖动后缓冲提示 + 进度上报去重/失败重试队列 | `Feed.tsx`、`FeedErrorState.tsx` | 中 |
| S2-11 | 前端：分类 Feed 入口（chips + 分类页"开始刷播" + `?filter=category:<id>`） | `FeedFilterChips.tsx`、`Categories.tsx`、`Feed.tsx` | 中 |
| S2-12 | 偏好扩展：`pureMode/videoScale/doubleTapLike/pauseOnHidden` | `preferencesService.ts`、`routes/preferences.ts`、`uiStore.ts` | 低 |
| S2-13 | 文档：Feed 契约、偏好字段、播放交互说明 | `documents/legacy/api-endpoints.md`、`documents/legacy/system-design.md` | 低 |

**验收标准**

1. 分类页任一分类可"开始刷播"，Feed 只在该分类内上下滑动，退出后回到原上下文。
2. 快速上滑时松手立即起播目标视频，无黑屏、无回到上一条的错位；连续快滑 5 次不串台。
3. 双击出红心并持久化喜爱（刷新后仍为已喜爱）；双击不取消；单击仍有暂停效果且不与双击冲突。
4. 纯净模式刷新后保持；`J` 键与按钮均可切换；纯净模式下侧栏、导航、信息卡、chips 全部隐藏。
5. 横屏视频默认不被裁切，竖屏视频铺满；四个档位与 4 级放大均可切换并持久化。
6. 视频加载失败时展示原因与重试按钮，重试可恢复播放。
7. 播放 2x 长按松手后恢复原倍速；切卡/切后台后不会残留加速状态。
8. `npm run typecheck`、`npm run build` 通过。

**风险与缓解**

- `Feed.tsx` 重构与 S1 的 Feed 改动可能冲突：先合 S1 的接口与类型，再动 `Feed.tsx`；S2 内部按"hook → 手势 → 点击 → 纯净/缩放 → 预加载"顺序小步提交。
- 分页与"从当前视频进入"定位的兼容：游标模式下需先按 `?video=` 命中项拉取相邻窗口（见决策 D6）。

---

### Sprint 3：喜爱 + 收藏

**目标**：喜爱与收藏分离；收藏夹可自定义；收藏夹独立 Feed。

| ID | 任务 | 交付物 | 复杂度 |
|----|------|--------|--------|
| S3-01 | `favorite_folders` + `favorite_folder_items` 迁移；建立默认收藏夹；回填旧 `favoriteVideoIds` | `db/migrations.ts` | 中 |
| S3-02 | `favoritesService`：收藏夹 CRUD（默认夹保护、归一化、排序）、条目增删、计数 | `services/library/favoritesService.ts` | 中 |
| S3-03 | 收藏夹路由 + 条目路由 | `routes/favoriteFolders.ts`、`app.ts` | 低 |
| S3-04 | 喜爱列表 + 收藏/收藏夹列表 API（复用 Feed 查询，`filter=liked|favorite|favorite-folder:<id>`） | `routes/videos.ts`、`favoritesService.ts` | 中 |
| S3-05 | 前端：`Favorites.tsx` 重写为三 Tab（喜爱/收藏/收藏夹），服务端分页、进度条、移除、播放（带 filter 上下文） | `pages/Favorites.tsx` | 中 |
| S3-06 | 前端：播放器收藏操作（星标 = 默认收藏夹；长按/二级菜单选收藏夹），乐观更新 + 失败回滚 | `Feed.tsx`、`FavoriteSheet.tsx` | 中 |
| S3-07 | 前端：收藏夹管理（新建/改名/删除/排序）与独立 Feed | `Favorites.tsx`、`Feed.tsx` | 中 |
| S3-08 | 迁移兼容：`favoriteVideoIds` 只读兼容 + 前端停用整数组写入 | `preferencesService.ts`、`uiStore.ts` | 低 |
| S3-09 | 文档：收藏模型与接口 | `documents/legacy/api-endpoints.md`、`documents/legacy/system-design.md` | 低 |

**验收标准**

1. 双击/爱心只影响喜爱；星标只影响收藏；两者互不覆盖。
2. 一个视频可加入多个收藏夹；移出默认收藏夹后仍可在自定义收藏夹中看到。
3. 收藏夹列表按加入时间倒序，显示进度与来源；默认收藏夹不可删除。
4. 旧数据（升级前收藏）全部出现在默认收藏夹中，且不会重复。
5. 任一路由可"播放并刷这一批"：喜爱列表 → 喜爱 Feed；收藏夹 → 该收藏夹 Feed。
6. 多标签页同时操作不再互相覆盖（独立表按条目写入）。

---

### Sprint 4：搜索 + 历史

**目标**：能搜到；最近看过可见可删；续播位置可靠。

| ID | 任务 | 交付物 | 复杂度 |
|----|------|--------|--------|
| S4-01 | `watch_history` 迁移 + 从 `playback_state` 回填 | `db/migrations.ts` | 中 |
| S4-02 | 进度写入改造：`reportProgress` 更新 `last_played_at`、观看阈值（≥2s）、完成余量（距结尾 ≤3s）、续播阈值 | `playbackState.ts`、`routes/videos.ts` | 中 |
| S4-03 | `historyService`：快照 upsert（本地 JOIN `videos`，远程用 Feed 元数据）、分页、删除、清空 | `services/library/historyService.ts` | 中 |
| S4-04 | 历史路由 | `routes/history.ts`、`app.ts` | 低 |
| S4-05 | 搜索服务与路由（标题/文件名/分类名/文件夹名，LIKE 转义，按匹配位置与时间排序） | `services/library/searchService.ts`、`routes/search.ts` | 中 |
| S4-06 | 标签（若决策 D2 选择独立）：`tags`/`video_tags` + 归类接口 + 搜索纳入 | `migrations.ts`、`tagsService.ts`、`routes/tags.ts` | 中 |
| S4-07 | 前端：`History.tsx`（列表/进度/继续播放/删除/清空确认/空状态） | `pages/History.tsx`、`App.tsx` | 中 |
| S4-08 | 前端：`Search.tsx`（输入防抖 250ms、结果列表、点击进入 `?filter=` 或单条播放） | `pages/Search.tsx`、`App.tsx` | 中 |
| S4-09 | 前端：续播可靠性（Feed 内进度优先生效、`visibilitychange` 上报、失败重试队列上限 50） | `useFeedPlayback.ts`、`Feed.tsx` | 中 |
| S4-10 | 前端：标签展示与编辑（信息卡 + 选择器，复用分类 Sheet 形态） | `Feed.tsx`、`TagSheet.tsx` | 中 |
| S4-11 | 文档：历史/搜索/进度口径 | `documents/legacy/api-endpoints.md`、`documents/legacy/system-design.md` | 低 |

**验收标准**

1. 搜索中文文件名可命中（大小写、空格不敏感）；分类名与文件夹名可命中；结果点击可播放并进入对应 Feed。
2. 观看 ≥2 秒才进入历史；历史按最近观看倒序；进度条比例正确。
3. 删除单条与清空全部生效，且不会因其它标签页上报而"复活"（删除同时清理该视频 `playback_state.resume_position_seconds`）。
4. 刷新页面或换设备后，从上次位置续播；距结尾 ≤3 秒或续播位置 <3 秒时不跳转。
5. 页面切后台立即暂停并上报进度；断网期间产生的进度在恢复后补发。
6. 重扫后历史条目仍在（快照表不依赖 `videos`）。

---

### Sprint 5：资源库维护

**目标**：扫描可增量、任务可恢复、缓存可管理、数据可备份迁移。

| ID | 任务 | 交付物 | 复杂度 |
|----|------|--------|--------|
| S5-01 | 扫描任务进 `jobs`（`type=scan`），`jobWorker` 处理 + 进度 + 去重 | `jobService.ts`、`jobWorker.ts`、`mountedFolders.ts` | 高 |
| S5-02 | 增量扫描：新增/变更/未变/缺失 四分类统计与执行；变更时清理旧缩略图与转码产物 | `mountedFolders.ts`、`videoIndex.ts`、`mediaProcessor.ts` | 高 |
| S5-03 | 任务恢复：启动重排 `running→queued`（已有）+ `processing` 僵尸回退 + 扫描中断可重入 | `db/index.ts`、`jobWorker.ts` | 中 |
| S5-04 | 任务结果摘要（`added/updated/missing/unchanged`）落库并在文件夹页/设置页展示 | `mountedFolders.ts`、`folders.ts`、`Settings.tsx` | 中 |
| S5-05 | 存储统计与清理服务（DB/缩略图/转码/上传临时目录；孤儿文件识别；dryRun） | `services/maintenance/storageService.ts`、`routes/maintenance.ts` | 中 |
| S5-06 | 备份导出（JSON 信封：`format/version/exportedAt/appVersion` + 用户数据白名单） | `routes/backup.ts`、`backupService.ts` | 中 |
| S5-07 | 备份导入（zod 校验、`dryRun` 预览计数、按 `updated_at` 较新合并、分类按名称合并） | `routes/backup.ts`、`backupService.ts` | 高 |
| S5-08 | 前端：设置页"数据维护"（存储占用、清理按钮 + 二次确认、扫描状态） | `Settings.tsx` | 中 |
| S5-09 | 前端：设置页"备份"（导出下载、导入选择文件 + 预览 + 确认） | `Settings.tsx` | 中 |
| S5-10 | 前端：文件夹页扫描进度与结果（复用 jobs 展示） | `FolderBrowser.tsx`、`FolderVideos.tsx` | 中 |
| S5-11 | 工程卫生：`.dockerignore` 增加 `references`；版本号提升到 `0.3.0`；发布说明 | `.dockerignore`、`package.json`、`README` | 低 |
| S5-12 | 文档：增量扫描、任务、维护接口、备份格式 | `documents/legacy/api-endpoints.md`、`documents/legacy/system-design.md` | 低 |

**验收标准**

1. 对 1000+ 文件目录二次扫描：未变文件不重复探测/生成缩略图，仅新增/变更被处理；扫描期间可在设置页看到进度。
2. 扫描或转码中途重启服务：任务自动续跑；不存在永久 `processing` 状态的视频。
3. 删除源文件后重扫只标记缺失，不删用户数据；恢复文件后自动回到 Feed。
4. 清理操作先展示"将删除 X 个文件 / 释放 Y MB"，`dryRun` 不实际删除；只清理上传目录下的孤儿文件，不触碰挂载源。
5. 导出文件包含偏好、喜爱、收藏夹、分类、历史；不含凭据、挂载路径、索引与上传文件。
6. 导入非法/老版本文件被拒绝并给出可读原因；合法文件导入为合并，不覆盖更新数据。
7. `npm run build` 通过；FPK/Docker 构建产物可正常启动并完成首次扫描。

**风险与缓解**

- 扫描与转码共用 `jobWorker` 串行泵：扫描大库会阻塞转码 → 明确队列优先级（扫描 `queued` 内部按创建时间，转码优先），或为扫描单独使用更小并发且允许抢占。实施时在 `claimNextQueuedJob` 增加类型优先级。
- 清理误删：所有删除路径必须校验绝对路径位于 `uploads/` 之下，且先 `realpath` 防符号链接逃逸。

---

## 8. 交付顺序与并行约束

```text
S1（地基 + 分类）
  └─ S2（Feed 契约 + 播放器） ── S3（喜爱/收藏）── S4（搜索/历史）── S5（维护）
```

- **不可并行的点**：`Feed.tsx`、`db/migrations.ts`、`routes/videos.ts` 在任意时刻只允许一条改动线；其余文件可并行。
- **必须前置的依赖**：S2 依赖 S1 的 canonical id 与 filter 骨架；S3 依赖 S2 的 `video_likes` 与 Feed 聚合；S4 的续播依赖 S2 的 `useFeedPlayback`；S5 的增量扫描依赖 S1 的 upsert。
- **建议的提交粒度**：后端（迁移 → 服务 → 路由 → 文档）/ 前端（类型与 API → 组件 → 页面 → 样式），每个 Sprint 至少一次全链路自测。

---

## 9. 测试与验证

### 9.1 自动化

- 现状：无测试框架，仅有 `npm run typecheck`、`npm run build`。
- 建议（见决策 D13）：引入 `vitest`，先覆盖后端纯服务逻辑（临时 SQLite 文件）：
  - `categoriesService`：归一化、重名、改名、删除级联、目录派生。
  - `videoIndex` 扫描 diff：新增/变更/未变/缺失 + 二次扫描幂等。
  - `favoritesService`：默认夹保护、多归属、条目幂等。
  - `historyService` 与 `playbackState`：阈值、完成、续播规则、乱序写入。
  - `backupService`：信封校验、白名单过滤、合并策略。
- 前端不引入 E2E，改用下方手工清单 + 类型约束。

### 9.2 手工验收矩阵（每个 Sprint 至少跑一遍）

| 场景 | 检查点 |
|------|--------|
| 桌面 Chrome / 移动端 Safari / Android Chrome | 手势、双击、长按、纯净、缩放、断网重试 |
| 大库（>1000 文件） | 二次扫描耗时、Feed 首屏、分类切换 |
| NAS 只读挂载 | 扫描失败提示、缺失标记、不尝试写源目录 |
| ffmpeg 缺失 | 缩略图缺失时的占位、转码失败不阻塞浏览 |
| 中断恢复 | 扫描中转码中重启，任务续跑、状态一致 |
| 升级路径 | 从 0.2.1 旧库升级：迁移成功、旧收藏回填、历史回填 |
| 多标签页 | 喜爱/收藏/进度互不覆盖 |

---

## 10. 风险登记

| 风险 | 影响 | 缓解 |
|------|------|------|
| 扫描 upsert 改动引入数据丢失 | 高 | 事务 + 迁移前 DB 备份 + 真实目录"两次扫描"回归 + 只做软标记 |
| `Feed.tsx` 单体文件持续膨胀 | 中 | S2 先抽 hook 与子组件；新功能一律不进 `Feed.tsx` 主体 |
| 游标分页与 `?video=` 定位冲突 | 中 | 以 `?video=` 为锚点向前后各取一页；无分页时保留全量路径 |
| 分类/标签双模型造成语义混乱 | 中 | 决策 D2 二选一，落地后不再新增第三套组织维度 |
| 自动分类反复"复活"用户删掉的分类 | 中 | 自动项带 `origin=auto`，设置项可整体关闭；文档写明行为 |
| 缩略图缓存陈旧 | 低 | URL 加 `?v=updatedAt` + 重扫时重生成 |
| 备份导入覆盖新数据 | 中 | 默认合并 + `dryRun` 预览 + 导入前自动导出当前数据 |
| 扫描任务与转码任务互相饿死 | 中 | `claimNextQueuedJob` 增加类型优先级与并发上限 |
| 时间/进度乱序覆盖 | 低 | 进度带 `clientUpdatedAt`，服务端按 `updated_at` 取新 |

---

## 11. 待拍板决策

> 回复编号即可（例如"D1 同意推荐；D4 选 B"）。未回复的按推荐项执行。

**D1 重扫策略**：是否在 S1 就把"整目录 delete+insert"改为 upsert + `missing_at` 软标记？
- A（推荐）：是。用户数据才能稳定，S5 增量扫描也依赖它。
- B：否，改用"用户数据独立表 + 每次扫描清空重建 videos"。实现更简单，但缩略图/转码关联与缺失追踪做不了。

**D2 分类与标签的关系**：S1 的"分类"与 S4 的"标签"是否共用一套多对多模型？
- A（推荐）：共用 `categories` 一张表，UI 上分「分类（组织与 Feed）」与「标签（检索）」两种视图/入口，避免双套数据。
- B：独立 `tags` + `video_tags`（沿用 `documents/legacy/system-design.md` 早期设计），两者可同时挂在一个视频上。
- C：Phase 2 不做标签，只在 S4 用分类名参与搜索。

**D3 目录自动分类规则**：
- 粒度：A（推荐）只取挂载根下**第一级子目录**；B 取完整相对路径（`旅行/2024` 生成层级名）；C 取**最深层目录名**。
- 开关：推荐提供全局开关 `autoCategory`，默认开启。
- 手动移除自动分类后，下次扫描是否重新加回？推荐：**会重新加回**（自动项以目录为准），需要"彻底不要"时关闭开关或改目录结构。

**D4 收藏模型**：
- A（推荐）：存在一个不可删除的"默认收藏夹"；星标一键加入/移出默认收藏夹；一个视频可属于多个收藏夹。
- B：收藏必须显式选择收藏夹（无默认夹），星标弹出选择器。
- C：收藏只有一层（无收藏夹），S3 只做喜爱/收藏两态。

**D5 旧收藏数据迁移语义**：现有 `preferences.favoriteVideoIds`（爱心按钮产生）应迁到哪一侧？
- A（推荐）：迁到「收藏」默认收藏夹（当前 UI 文案就是"收藏"）。
- B：迁到「喜爱」。
- C：两边都写。

**D6 Feed 分页**：
- A（推荐）：S2 引入轻量游标分页（默认 `limit=60`，`meta.hasMore/nextCursor`），前端"剩余 3 条时预取下一页"。
- B：Phase 2 不分页，保持全量返回，仅加过滤（库小、实现快，库大时首屏慢）。
- C：分页但默认 `limit=200`，作为折中。

**D7 信息架构**：
- A（推荐）：底部仍 4 项，`/favorites` 改为"我的"三 Tab（喜爱/收藏/收藏夹），`/history` 独立路由从"我的"进入，搜索放 Feed 顶部入口。
- B：底部改为 推荐/搜索/我的/文件夹/设置 五项。
- C：历史并入收藏页 Tab（不建独立路由）。

**D8 观看计数口径**：`POST /play` 何时计数？
- A（推荐）：前端在 `playing && currentTime >= 2` 时上报一次；后端仍兼容旧调用。
- B：保持现状（`play` 事件即计数），仅在历史侧用阈值过滤。
说明：影响"播放次数"排序与历史口径，需一次定死。

**D9 搜索范围**：
- A（推荐）：本地视频的 标题/文件名 + 分类名 + 文件夹名；LIKE 实现（中文无需分词）。
- B：额外纳入远程 MyTube（需上游接口，成本高）。
- C：引入 SQLite FTS5（需自己维护索引与中文分词策略）。

**D10 历史存储**：
- A（推荐）：独立 `watch_history` 快照表（标题/时长/来源落库），远程源删除后仍可展示。
- B：只 JOIN `videos` + `playback_state`，不建快照表（远程视频与已删文件无法展示）。
补充：删除历史时是否同时清空该视频的续播位置？推荐"是"。

**D11 扫描任务模型**：
- A（推荐）：扫描进 `jobs` 表（`type=scan`），带进度与恢复。
- B：保持内存 `activeScans` + `mounted_folders.scan_status`，只补"启动时重扫未完成目录"。

**D12 缓存清理尺度**：
- A（推荐）：只手动触发；清理范围 = 孤儿缩略图 + 孤儿转码产物 + 上传临时目录；默认不自动清理。
- B：增加定期自动清理（例如每周）与引用计数阈值。
- C：额外允许清理"长期未播放视频的转码产物"（会触发重新转码）。

**D13 测试框架**：是否引入 `vitest` 并只覆盖后端服务层（推荐：是）。若否，则仅靠 typecheck + 手工清单。

**D14 备份范围**：
- A（推荐）：导出 偏好（不含凭据）+ 喜爱 + 收藏夹 + 分类 + 历史 + 进度；不含 `mounted_folders`、`remote_sources`、`videos` 索引、上传文件。
- B：额外包含 `mounted_folders`（迁移到另一台机器时路径可能不存在）。
- C：额外包含 `remote_sources`（凭据加密，跨机解密需同一 `MIKMOK_PASSWORD`）。

**D15 时长/进度文案**：进度条与"继续观看"是否需要在列表页同时展示"上次观看时间"？推荐：是（历史页展示，收藏/喜爱页不展示）。

---

## 12. 附录：文件改动清单

### 后端

| 文件 | 动作 | Sprint |
|------|------|--------|
| `backend/src/db/index.ts` | 调用迁移；僵尸状态回退 | S1、S5 |
| `backend/src/db/migrations.ts` | 新增：版本化迁移 | S1 |
| `backend/src/services/library/videoIndex.ts` | upsert、missing、filter 查询、聚合字段 | S1、S2 |
| `backend/src/services/library/mountedFolders.ts` | 扫描 diff、扫描任务、结果摘要 | S1、S5 |
| `backend/src/services/library/categoriesService.ts` | 新增 | S1 |
| `backend/src/services/library/favoritesService.ts` | 新增 | S3 |
| `backend/src/services/library/historyService.ts` | 新增 | S4 |
| `backend/src/services/library/searchService.ts` | 新增 | S4 |
| `backend/src/services/library/playbackState.ts` | 阈值、`last_played_at`、合并 | S4 |
| `backend/src/services/library/mediaLibrary.ts` | 透传新查询 | S1–S4 |
| `backend/src/services/media/mediaProcessor.ts` | 变更源清理产物 | S5 |
| `backend/src/services/maintenance/storageService.ts` | 新增 | S5 |
| `backend/src/services/maintenance/backupService.ts` | 新增 | S5 |
| `backend/src/services/jobs/jobService.ts` | `scan` 类型、优先级、幂等 | S5 |
| `backend/src/services/jobs/jobWorker.ts` | 处理扫描任务 | S5 |
| `backend/src/services/preferences/preferencesService.ts` | 新偏好字段、收藏键废弃 | S2、S3 |
| `backend/src/routes/categories.ts` | 新增 | S1 |
| `backend/src/routes/favoriteFolders.ts` | 新增 | S3 |
| `backend/src/routes/history.ts` | 新增 | S4 |
| `backend/src/routes/search.ts` | 新增 | S4 |
| `backend/src/routes/maintenance.ts` | 新增 | S5 |
| `backend/src/routes/backup.ts` | 新增 | S5 |
| `backend/src/routes/videos.ts` | filter/分页、喜爱、缩略图缓存头、字段扩展 | S1–S4 |
| `backend/src/routes/stream.ts` | HEAD | S2 |
| `backend/src/routes/preferences.ts` | 新字段校验 | S2 |
| `backend/src/routes/folders.ts` | 扫描摘要、任务 | S5 |
| `backend/src/app.ts` | 注册新路由 | S1、S3–S5 |

### 前端

| 文件 | 动作 | Sprint |
|------|------|--------|
| `frontend/src/types/library.ts` | 新增 | S1 |
| `frontend/src/api/library.ts` | 新增 | S1 |
| `frontend/src/api/client.ts` | `apiRequestWithMeta` | S2 |
| `frontend/src/hooks/useCategories.ts` | 新增 | S1 |
| `frontend/src/hooks/useFeedList.ts` | 新增 | S2 |
| `frontend/src/hooks/useFeedPlayback.ts` | 新增 | S2 |
| `frontend/src/components/feed/CategorySheet.tsx` | 新增 | S1 |
| `frontend/src/components/feed/FeedFilterChips.tsx` | 新增 | S2 |
| `frontend/src/components/feed/HeartBurst.tsx` | 新增 | S2 |
| `frontend/src/components/feed/FeedErrorState.tsx` | 新增 | S2 |
| `frontend/src/components/feed/FavoriteSheet.tsx` | 新增 | S3 |
| `frontend/src/components/feed/TagSheet.tsx` | 新增 | S4 |
| `frontend/src/pages/Feed.tsx` | 重构 | S1–S4 |
| `frontend/src/pages/Favorites.tsx` | 重写 | S3 |
| `frontend/src/pages/History.tsx` | 新增 | S4 |
| `frontend/src/pages/Search.tsx` | 新增 | S4 |
| `frontend/src/pages/Categories.tsx` | 新增 | S1 |
| `frontend/src/pages/Settings.tsx` | 播放偏好/数据维护/备份/分类入口 | S2、S5 |
| `frontend/src/pages/FolderVideos.tsx`、`FolderBrowser.tsx` | 分类展示、扫描进度 | S1、S5 |
| `frontend/src/store/uiStore.ts` | 偏好迁移、筛选、移除收藏数组 | S1–S3 |
| `frontend/src/styles/global.css` | 缩放/红心/纯净/chips/sheet/进度/错误态 | S1–S4 |
| `frontend/src/i18n.ts` | 新状态文案 | S1–S5 |
| `frontend/src/App.tsx` | 新路由 | S1、S3、S4 |

### 文档与工程

| 文件 | 动作 |
|------|------|
| `documents/legacy/api-endpoints.md` | 全量新接口与参数 |
| `documents/legacy/system-design.md` | 新表、重扫语义、Phase 2 范围、Feed 会话与分页 |
| `documents/phase2-development-plan.md` | 本文件（定稿后作为实施基线） |
| `.dockerignore` | 增加 `references` |
| `package.json` | 版本 `0.3.0` |
| `README-zh.md` | Phase 2 能力说明 |

---

## 13. 建议的下一步

1. 你审阅本计划并对 §11 的 15 条决策给出选择（或直接接受推荐项）。
2. 我据此定稿本文件，并拆出 S1 的可执行任务清单（含具体函数与 SQL）。
3. 从 S1-01（迁移机制）与 S1-03（扫描 upsert）开始实施，先做一个"两次扫描不丢数据"的闭环验证。
