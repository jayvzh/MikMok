# Phase 0：代码审计与基线确认

> 审计日期：2026-12-25  
> 路线依据：[roadmap.md](roadmap.md) 的 Phase 0 与“当前第一条 AI IDE 任务”  
> 代码基线：`b575bb1`，审计开始时工作区并非干净；既有改动集中在 `.gitignore`、Dockerfile、依赖清单及 FnOS 打包文件，本次未修改这些文件。  
> 审计边界：以当前 `backend/src`、`frontend/src`、部署与打包脚本为准；`references/`、`node_modules/`、`dist/` 不作为本项目实现依据。未进行运行时渗透、压力测试、依赖漏洞扫描或真实媒体库验收。

## 0. 结论摘要

MikMok 已经具备“本地目录 + 上传 + MyTube 只读聚合”的可用闭环，包括本地递归扫描、FFprobe、双尺寸缩略图、H.264/AAC 转码、Range 播放、三卡 Feed、续播状态、单一收藏列表和基础 FnOS 安装流程。但它还不是 roadmap 所描述的统一、可整理、可长期维护的资源库。

最重要的判断如下：

1. **`videos` 不能直接视为统一媒体资源主表。**它是与 `mounted_folders` 强绑定的本地文件快照表：`folder_id NOT NULL`、`source_path NOT NULL UNIQUE`、多个本地文件属性 `NOT NULL`，查询还使用 `INNER JOIN mounted_folders`。MyTube 视频目前只存在于远程适配器和内存目录中，不写入该表。
2. **已经有初步的统一播放身份，但没有完整的统一来源抽象。**`local:<sha1(realpath)>` 与 `mytube:<sourceId>:<videoId>` canonical ID 已用于详情、播放状态和偏好；本地与远程 DTO 也在 Feed 中合并。但来源能力、可用性、分页、元数据和持久化模型仍由各服务分别处理。
3. **当前最危险的数据写入是整目录替换和扫描失败清空。**成功扫描会先 `DELETE FROM videos WHERE folder_id=?` 再插入；扫描异常时 `clearFolderVideos()` 也会删除该目录全部索引。现有播放状态和收藏因没有指向 `videos` 的外键而暂时不会被级联删除，但视频行会消失，且未来若直接增加级联用户关系会造成数据丢失。
4. **Favorite 是单个扁平 ID 数组，不是点赞表，也不是命名收藏夹。**它存储在 `app_state` 的 JSON 中，更新时整数组覆盖；快速操作或多端操作存在丢失更新风险。收藏页通过拉取完整 Feed 再过滤，因此会隐藏不在当前 Feed 中的收藏。
5. **Feed 没有分页和筛选参数。**后端每次合并全部本地可播放视频和全部启用 MyTube 源目录，`hasMore` 恒为 `false`；前端只请求一次，没有游标、加载更多或按来源队列播放。排序为 `updatedAt DESC`、同时间按标题升序，没有跨源去重。
6. **播放恢复和快速切换存在未经运行时复现的竞态风险。**旧媒体事件、换片 cleanup、共享 `activeVideoRef`、详情与恢复 ID 的校验不完整；`lastActiveVideoId` 的自动写入未等待偏好水合。进入 Phase 2 分类 Feed 和更多手势前，应先补身份校验与回归测试。
7. **MyTube 只有按需读取和媒体代理，没有写入、下载、主动同步或收藏回写。**远程目录缓存约 30 秒；没有上游分页、搜索转发、后台采集任务或本地持久化副本。
8. **本地分类能力基本为空。**没有分类、标签、用户收藏夹或其关联表。远程 collections、作者聚合和 `folderName` 只能作为元数据、来源范围或展示线索，不能直接当成本地分类系统。
9. **鉴权不足以保护普通 LAN 暴露，更不适合直接公网。**只有 `/api/remote-sources` 要求会话和写操作 CSRF；视频、目录、上传、删除、偏好、进度、任务和媒体流均可匿名访问。标准 Compose 还默认 `changeme`，服务默认监听 `0.0.0.0`。
10. **工程质量门禁和灾备不足。**没有项目自有自动化测试、测试框架或 CI；只有类型检查和构建。数据库无 `PRAGMA user_version`、有序迁移、升级前安全备份和回滚；SQLite 在线备份、配置/密钥恢复也未实现。

### 0.1 对 roadmap 八个重点问题的直接回答

| 问题 | 回答 |
|---|---|
| 当前视频表能否承担统一媒体资源索引？ | **不能按现状直接承担。**可继续承载本地文件与媒体产物；若要持久化远程资源、统一搜索或离线可用目录，需要扩展或新增轻量资源主表，并重建部分约束。 |
| 本地挂载、上传、MyTube 是否有统一来源抽象？ | **只有部分统一。**有 canonical ID、相近 DTO 和 Feed 合并；上传仍是特殊挂载目录，MyTube 是独立适配器，没有统一 Source/Location/Capability 接口。 |
| MyTube 支持哪些读写、采集和同步？ | **只读 GET + 流/图片代理 + 30 秒内存缓存。**无写入、无收藏同步、无服务器下载、无后台主动同步、无上游分页或搜索转发。 |
| Favorite、进度、Jobs、元数据到什么程度？ | Favorite 为可覆盖的 JSON ID 数组；进度为每视频一行，可累计播放次数和续播位置，但完成状态不落库；Jobs 实际只有串行转码；FFprobe/缩略图/转码已覆盖本地常见流程。 |
| Feed 如何排序、分页、预加载和恢复？ | 全量合并后按更新时间和标题排序，无分页；三卡 DOM，当前自动播放、下一条延迟预热；详情仅当前卡请求；恢复结合服务端与本会话内存位置，按 ID 只应用一次，但切换边界校验不足。 |
| 是否有可复用的分类实现？ | **没有本地分类/标签/多收藏夹。**可复用的是远程集合与作者的规范化、来源范围过滤，以及文件夹信息；不应把它们误当作用户分类。 |
| 当前鉴权是否足够私人/公网？ | 仅适合可信网络或 loopback 且使用强密码的单人场景；**普通 LAN 也应先补全局写保护与访问控制，公网必须先完成 Phase 4 鉴权门槛**。 |
| 哪些应复用、扩展或暂缓？ | 复用 canonical ID、播放状态键、扫描器、媒体处理、远程适配器、偏好服务和 FnOS 主链路；优先扩展迁移、扫描 diff、来源描述和 Feed 查询；暂缓多位置模型、FTS、HLS、多用户、推荐算法、MyTube 写回和采集系统。 |

## 1. 审计基线与验证结果

### 1.1 技术栈

- 根 workspace、backend、frontend 的 npm 包版本均为 `0.2.1`，要求 Node `>=22`。
- 后端：Express 5、better-sqlite3、Zod、Multer、cookie-parser、TypeScript/tsx。
- 前端：React 19、React Router 7、Zustand 5、Vite 6、TypeScript。
- 媒体：外部 `ffprobe`/`ffmpeg`，运行时镜像包含静态二进制。
- 部署：单镜像同时提供 API 与前端静态文件；标准 Docker Compose 和 FnOS 应用包两套入口。

依据：[package.json](../package.json#L13-L17)、[backend/package.json](../backend/package.json#L5-L30)、[frontend/package.json](../frontend/package.json#L6-L24)。

### 1.2 实际执行的检查

| 检查 | 结果 |
|---|---|
| `node --version` / `npm --version` | `v24.18.0` / `12.0.1`；不是 Docker 中的 Node 22 基线 |
| `npm run typecheck --silent` | 退出码 `0`，backend 与 frontend 均通过 |
| `npm run build --silent` | 退出码 `0`；Vite 成功转换 58 个模块 |
| 自动化测试 | 未发现项目自有 `*.test.*`、`*.spec.*`、测试依赖、测试脚本或 CI 配置，因此无可执行测试套件 |
| 实际 SQLite schema 只读查询 | `PRAGMA user_version = 0`；用户表为 `app_state`、`jobs`、`mounted_folders`、`playback_state`、`remote_sources`、`videos`；未读取业务行数据 |
| 业务代码改动 | 无；仅新增本审计文档，构建产物位于已忽略的 `dist/` |

发布脚本也只执行类型检查和构建，不执行测试，见 [release.sh](../scripts/release/release.sh#L51-L55)。

## 2. 当前架构与数据流

```text
本地挂载目录 ──递归扫描──┐
Uploads 特殊挂载目录 ────┼─> videos（本地文件快照/技术元数据）
                         │      ├─> FFprobe / 缩略图 / 转码 jobs
                         │      └─> /api/videos/feed、文件夹列表、流
                         │
MyTube /api/videos ──30 秒内存缓存──> MyTubeVideo DTO / 流与图片代理
                         │
                         └─> 与本地 DTO 在 /api/videos/feed 内存合并

canonical video ID ──> playback_state（每视频一行，无外键）
                   └─> app_state.preferences.favorite_video_ids（JSON 数组）
                   └─> lastActiveVideoId 等其他偏好
```

关键边界：

- `mounted_folders` 只表示本地目录；Uploads 是系统创建的特殊目录，不是独立来源表。
- `remote_sources` 只保存 MyTube 连接、认证和范围配置，不保存远程视频。
- `jobs` 与视频通过 `related_entity_type/id` 多态关联，没有数据库外键。
- 前端没有独立的数据缓存层；Feed 快照、偏好和本会话续播位置主要在 Zustand 内存中。

## 3. 数据库审计

实际建表入口是 [index.ts](../backend/src/db/index.ts#L34-L151)；[schema.ts](../backend/src/db/schema.ts#L1-L3) 的 `tables` 为空，不是有效 schema 来源。数据库启用 WAL、`foreign_keys=ON`，但所有状态枚举基本只由应用层约束，数据库没有 `CHECK`。

### 3.1 表关系

```mermaid
erDiagram
    MOUNTED_FOLDERS ||--o{ VIDEOS : "folder_id FK ON DELETE CASCADE"
    MOUNTED_FOLDERS {
        TEXT id PK
        TEXT mount_path UNIQUE
    }
    VIDEOS {
        TEXT id PK
        TEXT folder_id FK
        TEXT source_path UNIQUE
    }
    PLAYBACK_STATE {
        TEXT video_id PK
        REAL resume_position_seconds
    }
    APP_STATE {
        TEXT key PK
        TEXT value
    }
    JOBS {
        TEXT id PK
        TEXT related_entity_type
        TEXT related_entity_id
    }
    REMOTE_SOURCES {
        TEXT id PK
        TEXT type
        TEXT base_url
    }
```

图中只有 `videos.folder_id → mounted_folders.id` 是实际业务外键。以下是**逻辑关系，不是外键**：

- `playback_state.video_id` 可保存本地或 MyTube canonical ID，无外键。
- `app_state` 中的收藏和 `lastActiveVideoId` 是 JSON 或文本 ID，无外键。
- `jobs.related_entity_type/id` 是多态关联，无外键。
- `remote_sources` 与本地视频、播放状态、收藏均无外键。
- 删除挂载目录会级联删除 `videos`，但不会清理播放状态、收藏数组或 jobs。

### 3.2 当前字段清单

以下为代码中的实际结构；`videos` 的后 11 个字段通过启动时 `ensureColumn()` 追加。

```text
app_state
  key TEXT PRIMARY KEY
  value TEXT NOT NULL

mounted_folders
  id TEXT PRIMARY KEY
  name TEXT NOT NULL
  mount_path TEXT NOT NULL UNIQUE
  is_active INTEGER NOT NULL DEFAULT 1
  auto_scan INTEGER NOT NULL DEFAULT 0
  scan_interval_minutes INTEGER NULL
  max_depth INTEGER NULL
  scan_status TEXT NOT NULL DEFAULT 'pending'
  last_scanned_at INTEGER NULL
  created_at INTEGER NOT NULL
  updated_at INTEGER NOT NULL

videos
  id TEXT PRIMARY KEY
  folder_id TEXT NOT NULL REFERENCES mounted_folders(id) ON DELETE CASCADE
  title TEXT NOT NULL
  source_name TEXT NOT NULL
  source_path TEXT NOT NULL UNIQUE
  mime_type TEXT NOT NULL
  extension TEXT NOT NULL
  source_size INTEGER NOT NULL
  source_mtime_ms REAL NOT NULL
  indexed_at INTEGER NOT NULL
  container TEXT NULL
  video_codec TEXT NULL
  audio_codec TEXT NULL
  duration_seconds REAL NULL
  width INTEGER NULL
  height INTEGER NULL
  fps REAL NULL
  thumbnail_path TEXT NULL
  thumbnail_sm_path TEXT NULL
  playback_path TEXT NULL
  playback_status TEXT NOT NULL DEFAULT 'direct'

playback_state
  video_id TEXT PRIMARY KEY
  play_count INTEGER NOT NULL DEFAULT 0
  resume_position_seconds REAL NOT NULL DEFAULT 0
  last_played_at INTEGER NULL
  updated_at INTEGER NOT NULL

jobs
  id TEXT PRIMARY KEY
  type TEXT NOT NULL
  status TEXT NOT NULL
  related_entity_type TEXT NULL
  related_entity_id TEXT NULL
  payload_json TEXT NOT NULL
  progress_current INTEGER NOT NULL DEFAULT 0
  progress_total INTEGER NOT NULL DEFAULT 0
  progress_message TEXT NULL
  attempt_count INTEGER NOT NULL DEFAULT 0
  last_error TEXT NULL
  created_at INTEGER NOT NULL
  started_at INTEGER NULL
  finished_at INTEGER NULL
  updated_at INTEGER NOT NULL

remote_sources
  id TEXT PRIMARY KEY
  type TEXT NOT NULL
  enabled INTEGER NOT NULL DEFAULT 1
  name TEXT NOT NULL
  base_url TEXT NOT NULL
  auth_mode TEXT NOT NULL
  api_key_encrypted TEXT NULL
  session_cookie_encrypted TEXT NULL
  scope_mode TEXT NOT NULL
  collection_ids_json TEXT NOT NULL DEFAULT '[]'
  author_keys_json TEXT NOT NULL DEFAULT '[]'
  last_validated_at INTEGER NULL
  created_at INTEGER NOT NULL
  updated_at INTEGER NOT NULL
```

显式索引：

- `idx_mounted_folders_active(is_active, updated_at DESC)`。
- `idx_videos_folder_mtime(folder_id, source_mtime_ms DESC)`。
- `idx_videos_mtime(source_mtime_ms DESC)`。
- `idx_videos_playback_status(playback_status, source_mtime_ms DESC)`。
- `idx_jobs_status_created_at(status, created_at ASC)`。
- `idx_jobs_related_entity(related_entity_type, related_entity_id, created_at DESC)`。
- `idx_remote_sources_type_enabled(type, enabled, updated_at DESC)`。
- `playback_state.last_played_at` 没有索引；没有观看历史事件表。

### 3.3 迁移与启动恢复：部分实现

已实现：

- `CREATE TABLE/INDEX IF NOT EXISTS` 幂等初始化。
- 通过 `PRAGMA table_info` 检查并执行 `ALTER TABLE videos ADD COLUMN`。
- 将空播放状态回填为 `direct`。
- 启动时把遗留 `running` jobs 重置为 `queued`。
- ffprobe 可用时修复旧的非 H.264/AAC `direct` 候选，并重新入队 `needs_transcode` 视频。
- 旧 Windows 文件夹 ID 有懒迁移逻辑。

缺口与风险：

- 实际库 `user_version=0`，没有有序迁移表、迁移事务框架、down migration 或升级前快照。
- `ADD COLUMN` 无法补齐旧表的主键、唯一约束、外键，也无法改变 `NOT NULL` 或重建表。
- `running → queued` 不重置 `attempt_count`、`started_at`、进度或错误；多进程下还可能误重置另一存活进程的任务。
- 孤立的 `videos.playback_status='processing'` 不一定会被重新入队；启动扫描状态 `scanning` 也没有统一复位。
- 旧 Windows 文件夹 ID 迁移遇到 canonical 冲突时会删除旧文件夹及视频行，且没有额外备份。

依据：[index.ts](../backend/src/db/index.ts#L24-L151)、[mountedFolders.ts](../backend/src/services/library/mountedFolders.ts#L379-L413)、[server.ts](../backend/src/server.ts#L8-L26)。

### 3.4 视频身份、扫描和文件生命周期

**身份：**本地视频 ID 是 `sha1(realpath(sourcePath))`，对外再编码为 `local:<hash>`；不是持久 UUID，也不是内容哈希。移动、改名、挂载路径变化都会改变 ID。Windows 文件夹 ID 会小写化路径，但视频路径哈希没有同样的规范化。依据：[videoIndex.ts](../backend/src/services/library/videoIndex.ts#L112-L114)、[videoIds.ts](../backend/src/services/integrations/videoIds.ts#L14-L20)。

**扫描：**每次递归枚举目录；同一路径且大小、mtime 未变时，可复用 ffprobe、缩略图和播放产物，但数据库仍整目录删除再插入。没有 watcher、USN journal、扫描游标或真正的增量 upsert。依据：[scanner.ts](../backend/src/services/library/scanner.ts#L4-L80)、[mediaProcessor.ts](../backend/src/services/media/mediaProcessor.ts#L45-L130)、[videoIndex.ts](../backend/src/services/library/videoIndex.ts#L171-L203)。

**文件缺失与失败：**

- 成功扫描后，未出现在枚举结果中的旧视频会随整目录删除而消失，没有 `missing_at`、宽限期或 tombstone。
- 尚未重扫时，缺失文件的记录仍可能显示；播放 `stat` 失败才返回 `404 FILE_MISSING`。
- 扫描过程中任一目录读取等异常进入 catch 后，当前实现会清空该文件夹全部视频索引并标记 `error`。暂时未挂载或权限异常可能造成“目录还在、索引全空”。
- 删除挂载目录只删数据库记录，不删源文件；缩略图和转码产物也没有随目录删除而清理。
- `auto_scan`、`scan_interval_minutes`、`max_depth` 字段存在，但没有自动扫描调度器，也没有更新文件夹配置的 PATCH/PUT；`max_depth` 在手动扫描中生效。

**上传：**Uploads 是受保护的特殊目录；临时文件使用 UUID，最终进入独立批次目录，文件名经过清洗。只有扩展名白名单和单文件大小限制，没有魔数/实际媒体校验、内容去重、总配额或持久化批次。若上传完成时已有扫描正在进行，可能只并入当前扫描而没有扫描后补偿，极端情况下上传响应成功但本次索引尚未包含新文件。依据：[uploads.ts](../backend/src/routes/uploads.ts#L16-L105)、[uploadStore.ts](../backend/src/services/storage/uploadStore.ts#L16-L70)、[mountedFolders.ts](../backend/src/services/library/mountedFolders.ts#L467-L498)。

## 4. 当前 HTTP API 清单

统计口径：Express 显式注册的 32 个业务端点，包含 `/api` 与 `/stream`；不另计自动 HEAD、默认 OPTIONS、静态资源和 SPA fallback。路由总装见 [app.ts](../backend/src/app.ts#L40-L63)。

“公开”表示不要求登录会话；这些接口当前也没有统一 CSRF 校验。

| 方法 | 路径 | 鉴权 / CSRF | 用途 |
|---|---|---|---|
| GET | `/api` | 公开 | API 名称与硬编码版本 `0.1.0` |
| POST | `/api/auth/login` | 公开 | 密码登录并签发会话 |
| POST | `/api/auth/logout` | 公开 | 吊销当前会话并清 Cookie |
| GET | `/api/auth/status` | 可选会话 | 返回是否启用认证、是否登录及过期时间 |
| GET | `/api/folders` | 公开 | 文件夹、扫描状态和视频数 |
| POST | `/api/folders` | 公开 | 新增目录并排队扫描 |
| POST | `/api/folders/:id/scan` | 公开 | 触发扫描，通常返回 202 |
| DELETE | `/api/folders/:id` | 公开 | 删除挂载记录，不删除源文件 |
| GET | `/api/folders/:id/videos` | 公开 | 目录全部视频及播放状态 |
| GET | `/api/health` | 公开 | FFmpeg、转码、任务计数、数据库路径等 |
| GET | `/api/integrations/mytube/authors` | 公开 | 聚合作者 |
| GET | `/api/integrations/mytube/authors/:authorKey/videos` | 公开 | 作者视频 |
| GET | `/api/integrations/mytube/authors/:authorKey` | 公开 | 作者详情 |
| GET | `/api/integrations/mytube/assets/avatar/:sourceId/:videoId` | 公开 | 代理作者头像 |
| GET | `/api/jobs` | 公开 | 任务列表，`limit=1..100`，默认 20 |
| GET | `/api/jobs/:id` | 公开 | 任务详情，包含 payload/error |
| GET | `/api/preferences` | 公开 | 读取全局偏好 |
| PATCH | `/api/preferences` | 公开 | 部分更新收藏、lastActive、播放偏好 |
| GET | `/api/remote-sources` | 需会话 / 否 | 来源公开配置 |
| POST | `/api/remote-sources` | 需会话 / 是 | 新增来源 |
| PATCH | `/api/remote-sources/:id` | 需会话 / 是 | 更新来源 |
| DELETE | `/api/remote-sources/:id` | 需会话 / 是 | 删除来源 |
| POST | `/api/remote-sources/:id/test` | 需会话 / 是 | 绕过缓存测试连接 |
| POST | `/api/remote-sources/:id/discover` | 需会话 / 是 | 发现集合、作者和视频数 |
| POST | `/api/uploads` | 公开 | multipart 上传，字段 `files` 或 `files[]` |
| GET | `/api/videos/feed` | 公开 | 本地 + MyTube 全量 Feed |
| GET | `/api/videos/:id` | 公开 | 本地/远程详情和播放状态 |
| GET | `/api/videos/:id/thumbnail` | 公开 | 完整缩略图或远程代理 |
| GET | `/api/videos/:id/thumbnail-sm` | 公开 | 小缩略图，缺失时回退完整图 |
| POST | `/api/videos/:id/play` | 公开 | 播放次数 +1、更新 lastPlayedAt |
| POST | `/api/videos/:id/progress` | 公开 | 保存位置或完成状态 |
| GET | `/stream/:id` | 公开 | 本地 Range 文件流或 MyTube 流代理 |

统一成功响应为 `{ success: true, data, meta? }`。本地流支持单段 bytes Range、206、416、ETag、Last-Modified 和 `Cache-Control: private, max-age=120`；没有独立 HEAD 分支，Express 的默认 HEAD 行为不等于专门优化。依据：[stream.ts](../backend/src/routes/stream.ts#L47-L115)。

## 5. 核心领域能力审计

### 5.1 Feed、排序、分页与预加载

**后端现状：**

- `/api/videos/feed` 不读取任何筛选、limit、cursor、offset 或 sort 参数；传入也会被忽略。
- 本地仅包含 active 文件夹中 `direct/ready` 的视频；`needs_transcode/processing/failed` 不进 Feed，但仍可在文件夹列表看到。
- MyTube 仅包含启用来源，并按 `all/collections/authors/mixed` 在内存中过滤。
- 本地与远程直接拼接，按 `updatedAt DESC`、`title.localeCompare()` 升序；相同远程视频跨源可重复，本地与远程不去重。
- `meta = { hasMore: false, total: videos.length }`，没有 nextCursor。
- 任一 MyTube 源目录失败时，当前实现会在适配器层把**全部远程结果降级为空**，只保留本地，缺少按源隔离和部分失败提示。
- 远程视频缺少时间时可能以当前时间作为 `updatedAt`，缓存刷新后排序可能跳动。

依据：[videos.ts](../backend/src/routes/videos.ts#L50-L64)、[videoIndex.ts](../backend/src/services/library/videoIndex.ts#L205-L213)、[mytubeAdapter.ts](../backend/src/services/integrations/mytubeAdapter.ts#L560-L616)。

**前端现状：**

- Feed 只请求一次完整列表；没有 AbortController、分页加载、触底追加或手动重试按钮。卸载/刷新仅有 `cancelled` 标志，不能中止 HTTP 请求。
- Zustand `feedSnapshot` 只在内存中保存最近列表；再次进入 Feed 可先显示快照并后台刷新，但刷新失败时现有错误分支可能连可用快照也一起替换为错误页。
- DOM 只渲染前、当前、后三张卡，但数组仍是完整列表；首尾通过取模循环，不会加载下一页。
- 当前卡 `preload="auto"`，下一条在开始播放约 700ms 后预热为 `auto`；上一条只有 metadata，详情只请求当前视频，不预取相邻详情。
- 当前详情请求使用布尔取消标志；没有请求序号和统一详情缓存。
- 从收藏、文件夹、作者进入时都只跳转 `/feed?video=<id>`，不传来源队列或筛选上下文。目标不在全量 Feed 时，query 会被清除但没有明确“不在当前信息流”的反馈。
- 文件夹 A 切换到 B 时，旧 videos/meta 未先清空，B 返回前甚至失败后可能残留 A 的列表。

依据：[Feed.tsx](../frontend/src/pages/Feed.tsx#L371-L476)、[Feed.tsx](../frontend/src/pages/Feed.tsx#L478-L547)、[Feed.tsx](../frontend/src/pages/Feed.tsx#L718-L748)、[Favorites.tsx](../frontend/src/pages/Favorites.tsx#L31-L75)、[FolderVideos.tsx](../frontend/src/pages/FolderVideos.tsx#L33-L77)。

### 5.2 播放进度与恢复

已实现：

- `playback_state` 以 canonical video ID 为键，保存播放次数、续播位置、最后播放时间。
- `/play` 每次调用增加 `play_count` 并更新 `last_played_at`；位置不大于 0.5 秒时保留旧位置。
- `/progress` 保存位置；`completed=true` 时将位置清零，但不增加播放次数、不更新 `last_played_at`。
- 前端每约 5 秒、暂停、拖动结束、换片 cleanup 和 `pagehide` 时上报；普通请求失败后静默忽略，没有重试队列。
- 恢复位置取服务端值与本会话内存值的较大者，接近或超过片尾不 seek；每个视频 ID 只应用一次。

缺口与风险：

- `completed` 不落库，没有完成时间、观看时长、进度百分比或播放事件；清零后无法区分“已看完”“手动回到开头”“从未播放”。
- `last_played_at` 只由 `/play` 更新，持续观看不会刷新；没有历史列表、继续观看查询或相应索引。
- 进度没有时长上限、会话 ID、版本或写入顺序；乱序请求可能让旧位置覆盖新位置。
- 换片 cleanup 捕获旧 ID，却通过共享 `activeVideoRef` 读取当前元素；旧 `play/pause/timeupdate` 也没有完整校验事件所属视频。代码路径存在“旧 ID + 新元素时间”和旧事件污染新状态的风险。
- 详情恢复 effect 只检查 `activeClipDetails.id`，没有严格确认它等于当前 `activeClip.id`。新视频 metadata 先到时，可能使用旧详情的恢复位置。
- `lastActiveVideoId` 恢复等待 `preferencesLoaded`，但 active index 的自动保存不等待；Feed 先返回时可能先写入默认第一条，随后与偏好 GET/PATCH 发生竞态。多个 lastActive PATCH 也没有顺序控制。
- `sendBeacon` 和 keepalive fallback 无法添加自定义 CSRF 头；以后给进度接口强制 CSRF 时必须同步改造离页上报。
- 页面隐藏只释放 Wake Lock，没有显式暂停；自动播放失败和媒体错误缺少用户可见重试。

依据：[playbackState.ts](../backend/src/services/library/playbackState.ts#L29-L107)、[Feed.tsx](../frontend/src/pages/Feed.tsx#L1017-L1066)、[Feed.tsx](../frontend/src/pages/Feed.tsx#L1120-L1348)、[uiStore.ts](../frontend/src/store/uiStore.ts#L218-L291)。

### 5.3 Favorite 与收藏页

- 后端没有 `videos.liked`、favorites 表或外键；默认值为空数组。
- GET/PATCH `/api/preferences` 支持 `favoriteVideoIds`，读取时 canonical 化、去重，写入时整体替换并保持首次出现顺序。
- `[]` 是有效值，会清空数组；没有版本号、ETag、乐观锁或单视频 add/remove。
- 前端 Zustand 先更新本地数组，再 fire-and-forget PATCH 完整数组；失败不回滚、不提示，快速点击可能提交相互覆盖的旧快照。
- 偏好 GET 水合与用户操作之间也没有 mutation 队列；旧 localStorage 只用于迁移和请求失败回退，迁移成功后删除。
- 收藏页请求完整 `/videos/feed`，按收藏 ID 顺序映射并过滤。因此“收藏数”只是当前 Feed 中可找到的数量；未转码、远程源不可用、远程已删除或未进入 Feed 的收藏不会显示。
- 没有收藏时间、命名收藏夹、收藏夹排序、备注、标签或收藏与播放列表的独立队列。

依据：[preferencesService.ts](../backend/src/services/preferences/preferencesService.ts#L16-L83)、[preferences.ts](../backend/src/routes/preferences.ts#L9-L24)、[uiStore.ts](../frontend/src/store/uiStore.ts#L337-L344)、[Favorites.tsx](../frontend/src/pages/Favorites.tsx#L31-L75)。

### 5.4 Jobs、FFmpeg、缩略图与文件状态

**Jobs：**

- 类型实际只有 `transcode`；状态为 `queued/running/succeeded/failed`，没有 canceled/retrying。
- 同一视频活动任务先查后插入，可复用 queued/running；领取使用条件 UPDATE，但数据库没有活动任务唯一约束。
- 单进程内串行执行，两秒轮询；失败最多尝试 3 次，可重试错误立即重新排队，没有退避。
- 进度只有转码阶段的 `0/3..3/3`，不是实时百分比。
- 没有取消、暂停、手动重试、优先级、租约/心跳、任务事件或实时推送。
- 扫描、上传后处理、缩略图重建、远程同步均不是持久化 job；文件夹扫描只有进程内 `activeScans` Map，无扫描进度和取消。

依据：[jobService.ts](../backend/src/services/jobs/jobService.ts#L143-L224)、[jobWorker.ts](../backend/src/services/jobs/jobWorker.ts#L15-L167)。

**元数据与媒体产物：**

- FFprobe 提取视频/音频 codec、时长、宽高、fps；失败时可能回退为 `needs_transcode`。可用性检测结果在进程内永久缓存，且探测没有超时。
- 播放策略要求 MP4/M4V、H.264、音频为空或 AAC，否则转码；没有浏览器能力协商、REMUX、HLS、多清晰度。
- 缩略图在约 1 秒或短视频中点截图，生成普通 JPG 和最大宽度 360 的小图。
- 转码输出 H.264/AAC、faststart MP4，先写临时文件再 rename。
- 若数据库中的转码 `playbackPath` 已丢失，即使源文件仍在，也会返回 `FILE_MISSING`，不会自动回退源文件或重新转码。

依据：[playbackPolicy.ts](../backend/src/services/media/playbackPolicy.ts#L1-L25)、[metadataExtractor.ts](../backend/src/services/media/metadataExtractor.ts#L66-L103)、[thumbnailService.ts](../backend/src/services/media/thumbnailService.ts#L14-L75)、[transcodeService.ts](../backend/src/services/media/transcodeService.ts#L45-L89)。

### 5.5 MyTube 真实能力

| 能力 | 当前实现 |
|---|---|
| 来源配置 | 单个 MyTube 类型；`none/session_cookie/integration_api_key`；`all/collections/authors/mixed` 范围 |
| 凭据 | AES-256-GCM 加密；API 不返回明文，只返回 `hasCredential`；密钥来自 `REMOTE_SOURCE_SECRET`，未设置时回退 `MIKMOK_PASSWORD` |
| 视频读取 | 请求上游 `GET /api/videos`，接受数组或 `{ success, data }`；假定一次返回完整目录 |
| 集合读取 | 请求 `/api/collections`，失败时按空集合处理；集合可用于范围过滤和元数据展示，不是本地用户收藏夹 |
| 作者 | 从视频作者字段聚合，不依赖独立作者列表接口；支持作者详情和作者视频的内存过滤 |
| 搜索/分页 | 没有上游搜索转发，也没有 page/cursor/limit 或分页遍历 |
| 详情 | 通常使用已缓存目录；云流或签名缩略图需要时才请求上游 `/api/videos/:id` |
| 流/图片 | 支持本地路径、`mount:`、签名 URL、云端 401/403 后刷新详情重试；代理 Range 和部分条件请求/响应头 |
| 写入 | 未发现任何上游 POST/PUT/PATCH/DELETE |
| 下载/采集 | 不把远程媒体下载到 uploads，不持久化远程视频，不做后台主动同步 |
| 收藏/进度同步 | 无；只写 MikMok 本地状态 |
| 缓存与失败 | 成功目录缓存约 30 秒；无 in-flight 请求合并；Feed 单源失败会导致全部远程项被清空；远程删除后刷新即从目录消失，旧本地进度/收藏 ID 保留 |

依据：[mytubeAdapter.ts](../backend/src/services/integrations/mytubeAdapter.ts#L229-L263)、[mytubeAdapter.ts](../backend/src/services/integrations/mytubeAdapter.ts#L419-L523)、[mytubeAdapter.ts](../backend/src/services/integrations/mytubeAdapter.ts#L623-L760)、[remoteSources.ts](../backend/src/services/integrations/remoteSources.ts#L75-L100)。

### 5.6 分类、标签、收藏夹、搜索、历史与中文化

| 能力 | 状态 | 可复用线索 / 缺口 |
|---|---|---|
| 本地分类、分类 CRUD、视频多分类 | 未实现 | 无表、字段、路由；需新建 |
| 文件夹到分类规则 | 未实现 | 有 folder 元数据，但无规则、自动关系或手动/自动来源区分 |
| 标签 | 未实现 | 无 tag 表、关联表或筛选 |
| 用户收藏夹 | 未实现 | 只有一个扁平 favorite ID 列表；远程 collections 不是用户收藏夹 |
| 搜索 | 未实现 | 无搜索 API、FTS 或搜索 UI；`useSearchParams` 只识别 `video` |
| 播放历史/继续观看 | 未实现完整功能 | 有单行状态和 `last_played_at`，无事件、历史 API/UI |
| 双击喜爱 | 未实现 | 无双击识别；当前单击负责显示控件或暂停 |
| Fit/Fill/缩放 | 未实现 | 视频固定 `object-fit: cover` |
| 纯净模式 | 未实现为独立模式 | 仅有播放 5 秒后自动隐藏控件/底部导航 |
| PWA / Service Worker / 离线缓存 | 未实现 | 无 manifest、SW、PWA 依赖或安装元数据 |
| 中文国际化 | 部分实现，且以硬编码中文为主 | `index.html lang=zh-CN`；[i18n.ts](../frontend/src/i18n.ts#L1-L62) 只集中枚举、时长和日期格式，不是完整 i18n 框架 |

绝大多数文案直接写在 TSX 中；后端错误 code/message、远程名称、路径、codec、任务错误会原样展示。当前没有多语言资源切换需求，Phase 2 应保持中文文案不回退，不必为了抽象提前引入重型 i18n 框架。

前端路由为 `/feed`、`/favorites`、`/folders`、`/folders/:id`、`/authors/:authorKey`、`/settings`、`/login`；`/upload` 只重定向到 folders，独立 `Upload.tsx` 未接入路由，实际使用 `UploadPanel`。没有统一前端鉴权路由守卫。

## 6. 鉴权、CSRF 与部署安全

### 6.1 当前边界

- 密码来自 `MIKMOK_PASSWORD`，默认 `changeme`；使用环境变量明文共享密码和 `timingSafeEqual` 比较，没有用户表或密码哈希。
- 会话 token 随机生成，数据库/Map 只存 SHA-256 哈希；但会话保存在进程内 Map，重启或多实例不共享。
- 默认 7 天固定有效期，读取会更新 lastSeenAt，但不延长 expiresAt。
- `mikmok_session` 为 HttpOnly、SameSite=Lax；`mikmok_csrf` 可供前端读取；Secure 默认在生产开启，HTTP LAN 需显式处理。
- **只有 `/api/remote-sources` 使用会话守卫，且只有其写操作校验 `x-csrf-token`。**其他业务 API 和 `/stream` 没有全局认证。
- 无登录失败限流、上传/扫描限流、安全响应头、CSP、HSTS、HTTPS 服务端配置；CORS 默认仅允许 `http://localhost:5173`，但 CORS 不是访问控制。
- 上传只校验扩展名，JSON body 上限也复用 500 MB；没有总存储配额。
- 新增挂载目录时校验 `ALLOWED_MOUNT_ROOTS` 和目录重叠，但重扫旧目录时不重新检查允许根；收窄配置不会自动禁用既有挂载。
- 远程来源 URL 只做 Zod URL 校验；认证配置面有会话+CSRF，但没有私网/localhost/元数据地址限制、重定向逐跳校验、DNS 固定或出口防火墙，存在已认证 SSRF 与远程请求无超时/响应大小限制风险。
- 健康接口公开数据库路径，文件夹接口公开绝对挂载路径，远程详情可能公开 `baseUrl`。

依据：[app.ts](../backend/src/app.ts#L28-L38)、[authGuard.ts](../backend/src/middleware/authGuard.ts#L36-L71)、[auth.ts](../backend/src/routes/auth.ts#L22-L95)、[SessionService.ts](../backend/src/services/auth/SessionService.ts#L18-L74)、[env.ts](../backend/src/config/env.ts#L6-L30)。

### 6.2 可接受的部署前提

- **loopback / 本机单人：**仍建议强密码、最小允许根和 Origin/CSRF 防护；默认监听 `0.0.0.0`，只设置密码并不等于仅本机可访问。
- **受信任 LAN：**当前媒体、目录和写接口对同网段匿名开放，不能视为完整私人鉴权；至少应限制网络可达范围，并尽快补齐全局认证、CSRF、HTTPS 和昂贵接口限流。
- **公网：不适合直接开放。**必须先完成 roadmap Phase 4 的全局会话认证、写接口 CSRF/Origin、对象级访问、登录与上传限流、TLS/安全头、SSRF 出口控制和敏感信息收敛；不能依赖前端登录页或 CORS。

## 7. Docker、FnOS、持久化、发布与备份

### 7.1 容器与权限

- 镜像多阶段构建 Node 22、编译前后端、安装生产依赖并下载 FFmpeg；暴露 5552。
- 标准 Compose 持久化 `data`、`uploads`，并将媒体目录只读挂载到 `/mounts`；默认镜像为 `ghcr.io/franklioxygen/mikmok:latest`、`pull_policy: always`、端口绑定所有宿主接口、密码回退 `changeme`。
- 容器没有 `USER`，默认以 root 运行；没有 `cap_drop`、`security_opt` 或根文件系统只读。媒体挂载只读是已有隔离边界。
- 数据库和上传路径根据源码位置固定在 `/app/backend/data` 与 `/app/backend/uploads`，没有独立 `DATA_DIR/UPLOADS_DIR` 环境变量。
- 标准 Compose 未传递 `REMOTE_SOURCE_SECRET`、`MIKMOK_COOKIE_SECURE`，也没有 healthcheck 和日志轮转。生产默认 Secure Cookie 与普通 HTTP NAS 访问可能不兼容，需要 HTTPS 或显式 `MIKMOK_COOKIE_SECURE=0`。
- FnOS Compose 有 healthcheck 和 `json-file` 10 MB × 3 日志轮转，并显式 `MIKMOK_COOKIE_SECURE=0`；容器内 root 问题同样存在。

依据：[Dockerfile](../backend/Dockerfile#L73-L112)、[docker-compose.yml](../stacks/docker-compose.yml#L4-L24)、[docker-compose.yaml](../packaging/fnos/app/docker/docker-compose.yaml#L1-L47)。

### 7.2 FnOS 生命周期

- 安装向导校验端口、密码、时区、媒体绝对路径等；回调创建 data/uploads/media 并尽力设置 ACL。
- 升级脚本保留 data/uploads，但没有停写、SQLite 安全快照、配置/密钥备份、迁移前检查、健康门禁或失败回滚。
- 配置变更可重建容器，但只判断 `compose up` 命令成功，不等待 `/api/health` 或 healthy。
- 修改访问密码会改变默认远程凭据加密密钥；未独立设置 `REMOTE_SOURCE_SECRET` 时，旧 MyTube 凭据将无法解密，需要重新填写。向导已提示这一副作用，但 FnOS 未暴露独立密钥。
- 卸载默认保留数据；选择删除时会清空 `TRIM_PKGVAR` 和 `TRIM_PKGHOME`。由于安装/配置未禁止媒体目录嵌套在这两个根内，“外部媒体绝不会被删除”只在媒体目录位于清理根之外时成立；默认 `TRIM_PKGVAR/media` 也在删除范围内。应在 Phase 4 前增加路径排斥校验和更明确的卸载警告。

### 7.3 版本与发布

- npm 包为 `0.2.1`，FnOS manifest 为 `0.2.3`，`GET /api` 硬编码 `0.1.0`。FnOS 可以有独立包版本，但当前没有对应关系校验或发布说明。
- 正式脚本默认推送 GHCR 的 `franklioxygen/mikmok`，FnOS 却默认拉取 `jayvzh/mikmok:latest`；使用默认配置发布时，FnOS 不一定获得同一镜像。
- 发布脚本要求干净工作区、执行 typecheck/build、更新 npm 版本、构建推送镜像、提交并打 tag；不更新 FnOS manifest，也不构建/校验 FPK。
- tag 重复检查发生在版本文件改写之后；镜像推送早于 Git commit/tag/push，中途失败可能留下不一致发布状态。
- 两套部署都使用可变 `latest`，不利于固定版本、审计和回滚。

依据：[manifest](../packaging/fnos/manifest#L1-L14)、[release.sh](../scripts/release/release.sh#L51-L97)、[build-and-push.sh](../scripts/release/build-and-push.sh#L8-L49)。

### 7.4 备份、恢复与迁移

当前没有：

- SQLite `.backup`、`VACUUM INTO`、WAL 一致性快照或定时备份。
- 备份导出/导入 API、保留策略、恢复命令或恢复演练。
- 环境变量、访问密码、`REMOTE_SOURCE_SECRET` 的完整恢复说明。
- 上传视频、缩略图、转码产物的自动备份；外部 `/mounts` 的备份也不属于应用职责。
- 升级前自动备份、旧镜像保留、数据库 down migration 或应用版本回滚流程。

完整恢复至少需要一致的 SQLite、整个 uploads 目录、原部署环境变量以及远程来源加密密钥。只复制活动数据库主文件而忽略 WAL 不是可靠备份。完整备份功能可留在 Phase 4，但 **Phase 1 一旦引入表重建和数据迁移，必须先实现最小的迁移前快照与恢复演练**。

## 8. 能力状态总表

| 领域 | 已实现 | 部分实现 / 风险 | 未实现 |
|---|---|---|---|
| 本地资源 | 递归扫描、扩展名过滤、目录去重、Uploads、路径约束 | 全量 stat、整目录 delete+insert、失败清空、路径即 ID、无自动扫描 | 增量 upsert、missing 状态、内容哈希、单视频删除/编辑 |
| 远程资源 | MyTube 全量读取、范围过滤、作者/集合映射、流与图片代理 | 30 秒缓存、无分页/超时/按源失败隔离、无持久化副本 | 搜索转发、上游分页、写入、下载、主动同步 |
| 统一身份 | local/mytube canonical ID、旧裸 ID 兼容 | 本地路径变化即换 ID，畸形编码可致 500 | 持久内部 UUID、跨来源同内容合并、ID 映射 |
| 分类与整理 | 无 | 远程 collections/作者、文件夹可作展示和未来规则输入 | 分类、标签、用户收藏夹、批量整理、规则引擎 |
| Feed | 本地+远程合并、三卡播放、触摸/滚轮/键盘、下一条预热 | 全量读取、无筛选/游标/去重、队列上下文缺失、切换竞态 | 分页、分类/收藏/历史 Feed、搜索 Feed、推荐 |
| 喜爱/收藏 | 单一 ID 列表、爱心按钮、收藏页 | JSON 覆盖写、无失败回滚、依赖完整 Feed | 原子 like、收藏时间、命名收藏夹、收藏夹 Feed |
| 播放状态 | play count、续播位置、进度上报、服务端+内存恢复 | 完成不落库、乱序写入、切换校验不足 | 历史事件、继续观看、完成状态、多用户/会话 |
| 媒体处理 | FFprobe、双缩略图、H.264/AAC 转码、Range | 探测无超时、孤立 processing、产物丢失不回退、任务类型单一 | HLS、多清晰度、REMUX、实时转码进度、取消 |
| Jobs | 转码持久化、条件领取、有限重试、启动恢复 | 单进程串行、无租约/退避/取消/唯一约束 | 扫描等通用任务、心跳、优先级、管理操作 |
| 鉴权 | 密码登录、随机会话、哈希存储、Cookie、远程源 CSRF | 仅保护远程源、内存会话、默认弱密码、无限流 | 全局认证、密码哈希、持久会话、用户体系、完整安全头 |
| 部署 | Docker、FnOS 安装/配置/卸载、媒体只读、持久化 | root、版本/镜像不一致、Secure Cookie、升级无健康门禁 | 非 root 加固、自动备份、回滚、完整恢复 |
| 测试与 CI | typecheck、build | 无自动化回归证据 | 单元/集成/E2E、CI、迁移与播放器竞态测试 |
| PWA / i18n | 中文界面、基础安全区 CSS、Wake Lock | 文案硬编码、viewport 缺 `viewport-fit=cover` | 完整语言资源、manifest、Service Worker、离线缓存 |

## 9. 优先处理的风险顺序

以下优先级是相对于 roadmap 的功能开发顺序，不表示所有事项都必须在 Phase 2 前完成。

### 高：进入数据模型改造前必须处理

1. **建立版本化迁移和迁移前安全快照。**先覆盖当前 `user_version=0` 的真实库、旧库补列和 Windows ID 数据；表重建必须可回滚或有明确恢复步骤。
2. **停止扫描失败清空索引，并将成功扫描改为 diff/upsert + missing。**至少保证暂时挂载失败不破坏最后一次可用目录快照。
3. **新增用户关系时继续使用 canonical ID，且不设置指向 `videos` 的级联外键。**在本地视频身份尚未持久稳定前，避免分类、喜爱、收藏、历史随视频行删除。
4. **为扫描重跑、文件缺失/恢复、目录删除、旧 ID 兼容写集成测试。**没有这些测试，不宜直接重建 `videos` 约束。

### 高：开放网络或公网前必须处理

1. 全局保护 `/api` 与 `/stream`，覆盖目录、上传、偏好、进度、任务和媒体流；同步统一 CSRF/Origin，并处理 beacon。
2. 废弃标准 Compose 的公开默认密码，增加登录/上传/扫描限流、HTTPS/Cookie 策略和安全响应头。
3. 收敛健康详情、绝对路径、任务错误和远程 URL；给远程请求增加超时、响应上限和 SSRF 出口策略。
4. 修复 FnOS 卸载清理根与媒体目录的嵌套校验。

### 中高：Phase 2 Feed 与收藏体验前必须处理

1. 给媒体事件、详情响应、进度响应和 lastActive 写入增加视频身份/请求代数/顺序控制。
2. 偏好水合完成前排队 mutation；收藏改为单 ID 原子操作或带版本更新，并处理失败回滚。
3. 统一 Feed 查询契约，支持筛选、稳定排序、游标和确定性 tie-breaker；前端保留队列上下文、取消旧请求、按 ID 去重并隔离文件夹切换。
4. 收藏/喜爱列表改为按 ID 批量查询或专用关系查询，不再依赖完整推荐 Feed。

### 中：可靠性和发布一致性

- 修复孤立 `processing`、扫描 `scanning` 状态、上传与并发扫描的补偿。
- 统一 npm/FnOS/API 版本和镜像仓库，发布增加 FnOS manifest 校验及 FPK 步骤。
- 标准 Compose 增加 healthcheck、日志轮转和固定版本部署说明。
- 为远程单源失败增加隔离和可见提示，避免一个源拖垮全部远程结果。

## 10. 修订后的 Phase 1 范围

### 10.1 推荐的架构边界

**建议 Phase 1 不把 MyTube 全量物化进 `videos`，也不提前拆 `media_locations` / `media_sources`。**

采用两层定义：

1. **本地资源层：**保留 `videos` 作为本地文件与媒体产物表，继续服务扫描、缩略图、转码和流；Uploads 通过显式 `source_kind` 或系统文件夹判定为 `upload`，普通目录为 `local_mount`。
2. **统一读模型与用户身份层：**以现有 canonical `FeedVideo`/视频 DTO 和 `local:`、`mytube:` ID 作为跨来源契约；MyTube 继续通过适配器按需读取。分类、喜爱、收藏、历史和播放状态均围绕 canonical ID，而不是 `videos.id` 外键。

这样可以用较小改动支撑 Phase 2 的跨来源整理，同时避免复制一份远程目录却没有同步、失效和搜索需求。

只有当 Phase 1 评审明确要求“远程资源在源离线时仍可搜索/浏览”“统一持久化元数据”或“同一作品多来源合并”时，才新增轻量 `remote_video_cache` 或重建统一 `media_resources` 主表。若确需重建 `videos`，再放宽 `folder_id/source_path` 等本地约束；不要仅为增加一个 `source_type` 字段而做高风险表重建。

### 10.2 必做任务

1. **迁移与恢复地基**
   - 引入 `PRAGMA user_version` 和有序、事务化迁移。
   - 第一个迁移覆盖现有六表与 `ensureColumn` 后的结构。
   - 迁移前使用 SQLite 一致快照备份，至少保留最近一份；提供恢复演练记录。
   - 输出回滚方案；不能用“删除数据库重新扫描”代替用户数据回滚。

2. **来源与身份契约**
   - 明确 `local_mount`、`upload`、`mytube` 的来源描述、能力和不可变 ID 规则。
   - 保留现有 `local:<sha1(path)>` 与 `mytube:<sourceId>:<videoId>`，不批量改写播放状态和收藏。
   - 定义旧裸 hash、URL 编码和畸形 ID 的兼容/400 行为。
   - 适配器最小接口统一为 `list/get/resolveStream/resolveThumbnail/testConnection`，并显式声明只读、是否支持分页/搜索；不要求所有来源具备相同写入能力。

3. **扫描 diff 与可用性**
   - 按 `(folder_id, source_path)` 或稳定内部键做新增、变更、未变、缺失对齐，停止整目录删除重建。
   - 增加 `first_seen_at/last_seen_at/missing_at`（或等价 `availability`），与 `playback_status` 分离；`pending/processing` 继续表示媒体处理状态。
   - 扫描异常保留上一次成功快照；成功扫描后的缺失先软标记并从默认 Feed 排除，恢复后清除。
   - 本阶段不自动彻底删除缺失行，不清理用户关系；永久删除和保留期策略留到 Phase 4。

4. **重复识别与元数据扩展策略**
   - 第一版以“来源内稳定外部 ID / 本地真实路径”判重，不把标题、大小或文件名当作同一内容。
   - 同内容重复上传、跨来源同一影片暂不自动合并；内容哈希、inode 和多位置映射等出现真实重复问题后再做。
   - 为远程原始 URL、来源元数据和未来扩展预留明确字段或 JSON 命名空间，但不在本阶段实现完整元数据编辑。

5. **可测试性与回归**
   - 选择并落地一个可执行测试入口。后端建议使用 Vitest + Supertest 或等价 API 集成测试；前端先覆盖纯状态/请求顺序逻辑。
   - 让数据库路径可指向临时测试库，避免测试写入真实 `backend/data`。
   - 至少覆盖：v0 迁移、重复扫描、扫描失败、缺失/恢复、删除文件夹、旧 ID 播放状态、收藏 JSON 迁移、MyTube 单源失败。

### 10.3 暂不纳入 Phase 1

- 多用户、多设备进度同步。
- 完整远程视频采集、下载和后台同步。
- 跨来源内容去重/作品合并。
- 多文件位置、inode、内容哈希和自动归档。
- HLS、转码集群、推荐算法和智能分类。
- 完整备份 UI、任务取消、PWA 和正式鉴权重构；但迁移前最小备份与必要安全门槛例外。

### 10.4 阶段交付物

按 roadmap 输出：

- `phase-1-architecture.md`：来源分层、读模型、身份和适配器边界。
- `phase-1-data-model.md`：字段、索引、状态枚举、逻辑关系和兼容策略。
- 数据库迁移与回滚方案、迁移前快照及恢复验证。
- 来源适配器接口说明和能力矩阵。
- 可运行的迁移、扫描、身份与 API 回归测试。

实施前仍需按项目规则提交具体实施计划，得到确认后再改业务代码。

## 11. 修订后的 Phase 2 Sprint 顺序

现有 [phase-2-development-plan.md](phase-2-development-plan.md) 的 A1/A2/A3/A4/A5 与本次审计基本一致，可作为详细设计输入；但其 S4 搜索/历史、S5 备份/任务维护超出新版 roadmap 的 Phase 2 范围，应移回 Phase 3/4。其 15 项待拍板决策也需要按新路线重新确认，不能直接视为已批准。

建议顺序如下。

### Sprint 2.1：分类数据与手动分类

- 新增 `categories`、`video_categories`（名称可避免与远程 collections 混淆），支持排序、重命名、删除。
- 视频关联使用 canonical `video_id`，不设指向 `videos` 的级联外键；同一视频多分类。
- 先做手动分类和未分类视图；文件夹到分类的可选映射作为独立规则，自动关系与手动关系分来源保存。
- 详情和列表返回分类信息；扫描重跑、文件缺失、目录删除后分类仍保留。
- 不做标签、全局搜索、批量智能分类和远程 collections 双向同步。

### Sprint 2.2：统一分类 Feed、游标与切换正确性

- 扩展 `/api/videos/feed` 的 `filter=categories/folder/author/all`、`limit`、`cursor`，返回 `nextCursor/hasMore` 和稳定排序 tie-breaker。
- 第一版可以在远程目录合并/缓存后做内存分页，但必须明确：这减少响应与前端 DOM，并不等于解决上游全量拉取；不得宣称已有远程游标。
- 列表项携带进度、喜爱、分类和收藏夹摘要；`apiRequest` 需要保留 `meta`，不能继续只返回 `data`。
- 前端建立明确的 Feed 队列上下文（综合、分类、文件夹、作者、喜爱、收藏夹），目标视频不在当前页时定义“继续加载/未找到”的行为。
- 切分类或路由时 Abort/忽略旧请求、清空或按 key 隔离旧列表、按 ID 去重、加载下一页；只有确实存在下一页时才允许末尾继续，不应无条件循环。
- 在叠加新手势前修复：事件所属视频校验、cleanup 捕获旧 video 元素、详情 ID 一致性、恢复只应用于匹配 ID、lastActive 等待偏好水合及写入顺序。
- 增加快速切换、慢响应、旧详情、文件夹 A→B、分页重复/缺失的测试或可重复手工验收脚本。

### Sprint 2.3：喜爱与收藏夹

- 明确旧 Favorite 的产品语义。**推荐把现有 `favoriteVideoIds` 平滑迁移为 `video_likes`**：爱心即“喜爱”，保留全部旧 ID 和现有数据；新收藏夹是另一组实体。若产品坚持旧“收藏”名称，则应在实施前改为迁移到“默认收藏夹”，不能在代码中同时把同一数组当两种语义。
- 喜爱关系至少包含 canonical video ID 和 `created_at`；提供原子 add/remove 或带版本更新，避免整数组覆盖。
- 新增用户收藏夹及条目关系，支持 CRUD、排序、加入/移出和独立 Feed；收藏时间与排序字段在设计时确定。
- 收藏/喜爱页面使用专用查询或按 ID 批量详情，不再依赖完整推荐 Feed，确保缺失/远程不可用项有明确状态而不是直接消失。
- 偏好水合前排队操作，失败回滚或提示；多端并发不能静默丢失更新。
- 不做远程 MyTube 收藏回写，除非未来单独确认上游 API 和同步冲突策略。

### Sprint 2.4：播放器交互与资源释放

- 先从 `Feed.tsx` 抽出单一活动 ID、三卡 refs、播放/暂停、预加载和事件代数控件；保持现有手势与行为不变作为重构基线。
- 在正确状态机上增加双击喜爱及动画、Fit/Fill、纯净模式、移动端手势优化。
- 完善当前/下一条预热、可选上一条预热、相邻详情预取、错误重试、页面隐藏暂停、Wake Lock 与媒体资源释放。
- 为结束模式 `stop/next/repeat`、自动播放拒绝、后台恢复、快速往返切换、旧进度响应乱序建立验收。
- 不在本 Sprint 引入 HLS、原生播放器、弹幕、评论、推荐算法或新的媒体转码架构。

### Phase 2 明确移出的事项

- 标签、标题/作者/描述搜索、搜索页、播放历史和继续观看：**Phase 3**。
- 元数据编辑、来源 URL 展示和批量分类/打标签：按 roadmap 留在 **Phase 3**。
- 扫描/缩略图等持久化 Jobs、完整备份恢复、正式鉴权、PWA、日志与升级策略：**Phase 4**；仅迁移前最小备份和 Feed/收藏正确性修复前置。
- 内容采集与导入：**Phase 5**；不得把 MyTube 的只读目录缓存描述为采集系统。

## 12. 实施前需要确认的决策

以下决策不阻塞本审计，但会阻塞对应阶段的详细设计：

1. **Phase 1 是否必须支持远程源离线搜索/浏览？**推荐先不物化 MyTube；若必须，则需要 remote cache/resource 主表及同步失效策略。
2. **旧 Favorite 映射为“喜爱”还是“默认收藏夹”？**推荐映射为喜爱并保留 ID；若要保留旧收藏语义，则采用默认收藏夹迁移。
3. **文件缺失和删除挂载后，用户关系保留多久、何时允许清理？**推荐 Phase 1 永久保留 canonical ID，Phase 4 再提供显式清理。
4. **Feed 游标一致性要求。**推荐使用 `(updatedAt, title, id)` 不透明游标和去重；是否需要分页期间强一致快照会影响是否引入服务端快照/缓存。
5. **何时开放非可信 LAN 或公网。**一旦有该需求，全局鉴权、CSRF、限流和 TLS 从 Phase 4 提前成为发布门槛，而不是继续等待功能阶段完成。
