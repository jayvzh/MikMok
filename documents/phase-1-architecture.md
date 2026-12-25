# Phase 1：统一资源索引与来源架构设计

> 日期：2026-12-25  
> 状态：D1–D4 已确认；Phase 1A-1 迁移基础设施已完成，扫描 diff、缺失/归档和来源隔离仍待后续实施
> 依据：[roadmap.md](roadmap.md)、[phase-0-audit.md](phase-0-audit.md) 及当前 `backend/src` 实现  
> 配套文档：[phase-1-data-model.md](phase-1-data-model.md)、[phase-1-implementation-plan.md](phase-1-implementation-plan.md)

## 1. 目标与结论

Phase 1 只解决四件事：数据库可安全升级、本地索引可重复扫描且不误删、资源缺失与来源移除可恢复、跨来源身份和来源语义保持一致。

推荐架构：

1. **不重建统一媒体主表。**继续以 `videos` 表示本地文件及其媒体处理产物；MyTube 仍按需读取，不复制全量目录。
2. **不新增 `media_sources` / `media_locations`。**`mounted_folders` 是本地来源记录，`remote_sources` 是 MyTube 来源记录；统一的是来源描述、canonical ID 和读模型，不是强行合并存储。
3. **保留现有 canonical ID。**本地仍为 `local:<sha1(realpath)>`，MyTube 仍为 `mytube:<sourceId>:<videoId>`；不批量改写播放状态和收藏。
4. **扫描由整目录替换改为 diff/upsert。**只有完整、成功的扫描才能标记缺失；目录不可读、遍历不完整或处理异常时保留上一次索引。
5. **删除挂载改为归档来源。**不再物理删除 `mounted_folders` 及其 `videos` 行；重新添加同一路径可恢复原记录和 ID。源文件始终不删除。
6. **可用性与处理状态分离。**`availability_status` 表示文件是否仍在，`playback_status` 继续表示探测、转码和可播放状态。
7. **用户关系只存 canonical video ID。**现有 `playback_state` 和 `app_state` 收藏保持不变；Phase 2 的分类、喜爱、收藏夹也不得建立指向 `videos.id` 的级联外键。

本阶段不实现远程离线目录、跨来源内容合并、内容哈希、inode 跟踪、多位置模型、自动重命名识别、通用插件系统或完整备份 UI。

## 2. 现状约束与改动边界

以下结论直接来自 Phase 0，不再重复审计：

- 1A-1 实施前数据库为 `user_version=0`，启动初始化混合了建表、补列和运行时状态恢复；现在版本化迁移和快照由 [migrator.ts](../backend/src/db/migrator.ts)、[migrations.ts](../backend/src/db/migrations.ts) 负责，[index.ts](../backend/src/db/index.ts) 保留兼容导出，`running jobs → queued` 由 [server.ts](../backend/src/server.ts) 在 worker 启动前单独执行。
- 本地 ID 由真实路径计算，见 [videoIndex.ts](../backend/src/services/library/videoIndex.ts#L112-L114)；canonical 编解码见 [videoIds.ts](../backend/src/services/integrations/videoIds.ts#L14-L69)。
- 成功扫描会删除整目录视频，异常扫描也会清空索引，见 [videoIndex.ts](../backend/src/services/library/videoIndex.ts#L171-L203) 和 [mountedFolders.ts](../backend/src/services/library/mountedFolders.ts#L424-L465)。
- `videos.folder_id` 外键为 `ON DELETE CASCADE`，见 [index.ts](../backend/src/db/index.ts#L61-L72)。因此本期不物理删除挂载来源，避免触发级联。
- 播放状态没有指向 `videos` 的外键；收藏是 `app_state` 中的 canonical ID JSON 数组。
- MyTube 是只读远程目录，单个来源失败当前会使全部远程结果降级为空，见 [videos.ts](../backend/src/routes/videos.ts#L50-L64)。
- `mediaProcessor` 已能按路径、大小和 mtime 复用探测结果、缩略图和播放产物，见 [mediaProcessor.ts](../backend/src/services/media/mediaProcessor.ts#L45-L108)。Phase 1 应复用，而不是另建媒体处理管线。

## 3. 分层与职责

```text
React / 现有 API 调用方
  │  现有 FeedVideo、Folder、播放进度、偏好结构，仅增加可选字段
  ▼
Express routes
  ├─ folders.ts / uploads.ts        本地来源配置与上传入口
  ├─ videos.ts / stream.ts          按 canonical ID 读取、播放、上报状态
  └─ remoteSources.ts               MyTube 配置与连接测试
  │
  ├─ mountedFolderService           扫描编排、来源归档、扫描状态
  ├─ videoIndexService              本地 diff/upsert、缺失和查询
  ├─ mediaProcessor                 既有探测、缩略图、播放决策
  ├─ playbackStateService           canonical ID 播放状态
  └─ myTubeAdapterService           MyTube 目录、详情、流和图片代理
  │
  ├─ SQLite：app_state / mounted_folders / videos / playback_state / jobs / remote_sources
  └─ 文件系统与 MyTube 上游
```

### 3.1 本地资源层

`videos` 继续只描述本地文件：

- `id`：现有路径哈希，不含 `local:` 前缀。
- `folder_id`：所属本地来源；Uploads 仍是受保护的特殊 `mounted_folders` 行。
- `source_path`：当前 `realpath` 结果，继续作为同一来源内的扫描对齐键。
- `source_size`、`source_mtime_ms`：轻量内容变化签名。
- 媒体元数据、缩略图和转码产物：沿用现有字段与 jobs。

不为远程视频在该表建可空的 `folder_id`，也不为了容纳 MyTube 而放宽 `source_path`、`mime_type` 等本地约束。

### 3.2 统一读模型与身份层

统一的是对外 DTO 和 ID 规则：

| 来源 | canonical ID | 本地持久化 |
|---|---|---|
| 普通挂载 `local_mount` | `local:<sha1(realpath)>` | `videos` |
| Uploads `upload` | 同上 | `videos`，所属文件夹为系统 Uploads |
| MyTube `mytube` | `mytube:<sourceId>:<videoId>` | 不持久化视频，仅持久化来源配置和用户状态 |

本地 DTO 可增加 `sourceKind`、`sourceId`、`availabilityStatus`；现有 `folderId`、`remoteSourceId`、`remoteVideoId` 保留。`sourceId` 对本地是 folder ID，对 MyTube 是 remote source ID，不改变 canonical ID。

### 3.3 来源描述

不新增统一 `media_sources` 表。运行时来源描述由现有记录映射：

```ts
type SourceKind = "local_mount" | "upload" | "mytube";

interface MediaSourceDescriptor {
  kind: SourceKind;
  sourceId: string;
  name: string;
  enabled: boolean;
  capabilities: SourceCapabilities;
}
```

- 普通 `mounted_folders` 映射为 `local_mount`。
- 现有受保护 Uploads folder ID 映射为 `upload`；本期不增加可与实际路径不一致的 `source_kind` 冗余列。
- `remote_sources.type = "mytube"` 映射为 `mytube`。
- 未来 `ingested` 只有在确实增加采集归档目录和写入流程时才落为独立类型；本期不实现空适配器。

不新增 `GET /api/sources` 聚合接口。设置页继续使用 `/api/folders` 和 `/api/remote-sources`，避免形成暂无消费者的 API。

## 4. 来源适配器契约

适配器是逻辑契约，不是插件系统。本期不做动态加载、不新建独立微服务，也不要求所有方法具有相同实现。

```ts
interface SourceCapabilities {
  list: {
    supported: boolean;
    upstreamPagination: boolean;
    search: boolean;
  };
  get: boolean;
  resolveStream: boolean;
  resolveThumbnail: boolean;
  testConnection: boolean;
  scan: boolean;
  upload: boolean;
  serverDownload: boolean;
  write: boolean;
}

interface MediaSourceAdapter {
  readonly kind: SourceKind;
  readonly capabilities: SourceCapabilities;

  list(query: SourceListQuery): Promise<SourcePage>;
  get(ref: CanonicalVideoRef): Promise<NormalizedVideo | null>;
  resolveStream(ref: CanonicalVideoRef, request: StreamRequest): Promise<StreamResolution>;
  resolveThumbnail(ref: CanonicalVideoRef, size: "full" | "sm", request: StreamRequest): Promise<ThumbnailResolution>;
  testConnection(sourceId: string): Promise<ConnectionTestResult>;

  // 仅 capabilities.scan=true 时存在
  scan?(sourceId: string): Promise<ScanSummary>;
}
```

`SourceListQuery` 只表达当前真实存在的范围、作者/集合过滤和未来分页参数；`SourcePage` 保留 `items`、`hasMore`、`nextCursor` 和来源错误信息。Phase 1 不要求实现 cursor，也不把 MyTube 的 30 秒内存缓存描述为上游分页。

`StreamResolution` 是判别联合：本地返回文件路径及 Range/ETag 所需信息；MyTube 返回上游响应及需要转发的头。`ThumbnailResolution` 同理。路由仍负责 HTTP 响应和现有代理行为，避免把 Express 请求对象扩散到所有服务。

### 4.1 能力矩阵

| 能力 | local_mount | upload | mytube |
|---|---|---|---|
| `list` | 本地 SQLite 索引 | 本地 SQLite 索引 | 启用来源的远程目录及现有范围过滤 |
| `get` | 本地索引 | 本地索引 | 缓存目录，必要时现有详情请求 |
| `resolveStream` | 本地文件/转码产物 + Range | 同左 | 上游流代理 |
| `resolveThumbnail` | 本地缩略图 | 本地缩略图 | 上游图片代理 |
| `testConnection` | 目录可读检查 | 目录可读检查 | 现有 `/api/videos` 等连接测试 |
| `scan` | 支持 | 支持现有扫描 | 不支持主动同步 |
| `upload` | 不支持 | 支持现有上传入口 | 不支持 |
| `serverDownload` | 不适用；不复制文件 | 不适用 | **不支持** |
| `write` / 收藏回写 | 不修改源文件 | 仅应用管理的上传/产物 | **不支持** |
| 上游分页/搜索 | 不适用 | 不适用 | **当前均不支持** |

`list` 不是 `scan`：前者读取已有目录或远程缓存，后者刷新本地文件索引。MyTube 的“同步”只是按需重新获取目录缓存，不产生本地视频副本。

### 4.2 本期落地尺度

- 保留 `mountedFolderService`、`videoIndexService` 和 `myTubeAdapterService` 作为事实实现。
- 只在 `videoIds.ts` 或一个现有来源模块中定义共享类型，不建立 `sources/` 插件目录。
- 让 Feed DTO 的来源字段和 MyTube 按源失败处理使用该契约；不做一次性路由大重写。
- 等 Phase 2 出现统一批量详情、分类 Feed 或第二个真实写入来源时，再引入以 `(kind, sourceId)` 为键的 registry。

## 5. 扫描与资源生命周期

### 5.1 一次成功扫描的顺序

1. 检查文件夹存在、是目录且可读；必要时更新 `mount_path` 的现有行为保持不变。
2. 完整递归枚举并 `stat` 所有候选视频。任何目录读取失败、无法确认完整性的遍历错误，都中止本次扫描，不执行 missing diff。
3. 在写数据库前完成现有媒体处理。单个文件处理异常导致整批无法可靠完成时，同样不提交索引 diff；已生成的可覆盖产物可保留到下次使用。
4. 开启一个 SQLite 事务：
   - 读取该文件夹现有行并按 `source_path` 对齐。
   - 新增：插入完整字段、`first_seen_at`、`last_seen_at`，状态为 `available`。
   - 未变：仅更新 `last_seen_at`、`missing_at=NULL`、`availability_status=available` 等可用性字段；保留标题、探测信息、缩略图、转码字段和 `indexed_at`。
   - 变化：更新大小、mtime、标题及媒体处理结果；不得继续复用旧源文件对应的 `playback_path`。
   - 缺失：成功完整扫描中未出现的旧路径标记 `missing` 和 `missing_at`，不删除行。
5. 提交事务后再 enqueue 转码任务。扫描状态更新与索引 diff 的边界在实施计划中明确，避免状态显示成功而事务未提交。

扫描仍按 folder ID 串行；不同文件夹可并行。重复扫描不得改变已有 `videos.id`，也不得删除播放状态、收藏或 jobs。

### 5.2 未变化判定

第一版继续使用：

```text
same source_path
AND source_size 相同
AND source_mtime_ms 相同
```

满足条件且已有可复用产物时，跳过 FFprobe 和缩略图生成。只改文件名会得到新路径和新的路径哈希 ID，因此视为“旧文件缺失 + 新文件新增”，不声称自动识别为重命名。

不计算全文件哈希，不比较 inode，不以标题或大小单独合并重复视频。大小和 mtime 都被刻意保留的内容变化不在本期检测能力内。

### 5.3 异常和缺失语义

| 情况 | 索引动作 | 来源/API 表现 |
|---|---|---|
| 根目录未挂载、权限失败 | 不改任何视频行，不标记 missing | `scan_status=error`，记录最近失败；旧索引保留 |
| 子目录读取失败，扫描不完整 | 中止 diff，保留全部旧状态 | 本次不产生新的 missing 判定 |
| 扫描中个别文件暂时 `stat` 失败 | 按不完整扫描处理；第一版保守中止 | 避免把暂时不可访问误判为删除 |
| 完整扫描确认路径不存在 | 对应行标记 `missing` | 默认 Feed 排除；文件夹管理 API 可显示 |
| 文件恢复且再次完整扫描到 | 同一路径 upsert，清除 `missing_at` | 原 canonical ID、播放状态和收藏继续有效 |
| 删除/归档挂载来源 | 不物理删除来源和视频行 | 来源从默认列表消失，Feed 排除；用户关系保留 |
| 重新添加同一路径 | 恢复同一 folder 行并扫描 | 原视频行按路径重新对齐 |

“文件暂时无法访问”和“文件真正缺失”的区别不是一次 `stat` 的错误码猜测，而是**本次目录遍历是否完整**。只有完整扫描的缺席才能批量标记 missing。

### 5.4 可用性与媒体处理状态

- 数据库 `availability_status`：`unknown`、`available`、`missing`。
- 对已归档来源，DTO 可计算返回 `detached`，不必逐行更新。
- `unknown` 只用于旧库迁移后尚未完成首次验证的记录；为兼容现有 Feed，可按旧行为参与播放候选。
- `playback_status`：继续使用 `direct`、`ready`、`needs_transcode`、`processing`、`failed`；远程仍为 `remote`。
- `missing` 不改成 `failed`，`processing` 也不表示文件缺失。
- 默认 Feed 条件为：来源未归档且启用、可用性不是 `missing`、播放状态为 `direct/ready`。`unknown` 暂按非 missing 处理。

详情、播放和进度接口应能读取 retained missing 记录并返回可用性，而不是把它们当成从未存在；实际 stream/thumbnail 仍返回明确的 `FILE_MISSING` 或不可播放错误。已确认 missing 和已归档来源均可返回最小详情及 `availabilityStatus`；归档来源不向前端暴露绝对路径。

## 6. 身份兼容与用户关系

### 6.1 保持不变的行为

- 本地 `videos.id = sha1(sourcePath)` 不变。
- `local:` 和 `mytube:` 的编码规则不变。
- 旧裸本地 hash 在播放状态和偏好中继续接受；`playbackStateService.getState()` 的旧 ID 回退逻辑保留。
- 收藏数组不做强制重写；读取和 PATCH 继续 canonical 化、去重。
- MyTube source ID 和 remote video ID 的分段编码不变，远程 ID 中的冒号、斜杠、Unicode 必须可往返。

### 6.2 畸形 ID

`decodeURIComponent` 当前可能对畸形百分号编码抛错。Phase 1 应保证其变成受控的 `400 INVALID_VIDEO_ID`，而不是 500：

- 以 `local:` / `mytube:` 开头但无法解析：400。
- 非命名空间字符串：按旧裸本地 ID 兼容查询。
- 合法 canonical ID 但资源不存在：404。
- 数据库中已有的历史偏好和播放状态不删除；无法解析的畸形项保持原样或在既有规范化流程中跳过，不在迁移中批量清洗用户数据。

### 6.3 后续关系表原则

Phase 2 的 `video_categories`、`video_likes`、`collection_videos`、`video_tags` 均使用 `video_id TEXT` 保存 canonical ID：

- 不引用 `videos(id)`，不设置 `ON DELETE CASCADE`。
- 可以对 `video_id` 建普通索引。
- 外键只指向 category、collection、tag 等父实体；删除分类或收藏夹时级联删除的是该分类/收藏夹的成员关系，不是视频或用户对其他实体的关系。
- 本期不迁移 favorite JSON。Phase 2 将现有 `favoriteVideoIds` 迁移到固定的**默认收藏夹**，保留全部 canonical ID 和数组顺序；不得把这些旧记录写入 likes。
- Phase 2 的“喜爱”是独立能力：播放界面使用**红心**按钮，位置放在更上方；**五角星**表示收藏到默认收藏夹。两者的数据表、状态和 Feed 均分离。
- “单击红心 +1、长按 -1、按喜爱次数排序”是后续候选能力；若确认，likes 需要保存可增减的 `like_count`，而不只是布尔关系。语义、原子更新和排序索引见 [phase-1-data-model.md](phase-1-data-model.md#91-喜爱次数与排序后续候选不属于-phase-1)。

## 7. MyTube 部分失败隔离

`listFeedVideos` 对每个启用来源独立执行，使用 `Promise.allSettled`：

- 成功来源的视频继续进入合并 Feed。
- 失败来源记录不含凭据的 source ID、名称、错误码/日志，并在 Feed meta 中返回可选 `sourceWarnings`。
- 不再由一个来源 rejection 清空全部远程结果。
- 本地索引与远程目录仍在内存合并、排序；本期不引入远程分页或持久化。
- 单个视频详情、流或缩略图失败继续只影响该请求，不写入本地 missing，也不删除任何播放状态或收藏。

## 8. API 兼容原则

现有路由和响应壳保持不变，只做向后兼容的扩展：

- `GET /api/videos/feed`：列表 ID、排序和 `hasMore:false` 暂不变；排除 `missing`/已归档来源；可增加 `sourceKind`、`sourceId`、`availabilityStatus` 和 `meta.sourceWarnings`。
- `GET /api/videos/:id`：增加可用性和来源字段；missing 记录可返回详情及 `availabilityStatus=missing`。
- `GET /api/folders`：默认不返回已归档来源；增加 `sourceKind`、`missingVideoCount`、`lastSuccessfulScannedAt`、可选最近错误。`videoCount` 统计非 missing 的 retained 视频（含待转码、处理中和失败项），`missingVideoCount` 单独统计缺失项。
- `DELETE /api/folders/:id`：仍返回 `{ id, removed: true }`，但改为归档；不删除源文件。
- `POST /api/folders`：同一路径重新添加时恢复归档记录，而不是因 `mount_path UNIQUE` 返回冲突。
- 上传、`/play`、`/progress`、thumbnail、stream 的 URL 和请求体不变；只补充受控错误与可用性判断。
- 不新增批量删除视频、清空缺失记录、永久清除来源或 MyTube 写接口。

## 9. 方案比较与推荐

### 9.1 删除挂载：软归档 vs 重建表解除外键

**推荐软归档。**保留 `mounted_folders` 行并增加 `removed_at`，设置 `is_active=0`。

- 优点：无需重建 `videos`；现有外键、索引和媒体产物继续有效；同路径恢复简单；用户关系天然保留。
- 缺点：数据库会保留已移除来源；`mount_path` 唯一约束要求重新添加时复用/恢复行；需要过滤默认文件夹列表。

备选是重建 `videos`，将 `folder_id` 改为可空并 `ON DELETE SET NULL`，随后物理删除 folder。它能彻底移除来源行，但迁移复杂、外键重建风险高，而且仍需保留来源名称/路径才能解释历史资源。除非确定需要“删除来源即彻底删除来源配置”，否则本期不采用。

### 9.2 本地身份：路径哈希 vs 立即引入稳定 UUID

**推荐保留路径哈希。**

- 优点：零 ID 迁移，旧收藏和进度完全兼容，改动集中在扫描生命周期。
- 缺点：移动、改名或改变真实路径会产生新 ID，用户关系不会自动跟随。

备选是新增内部 UUID 和 ID alias 表，甚至切换到 `local:<uuid>`。它能解决改名后的身份稳定，但需要双写/解析别名、迁移旧 ID、处理收藏与进度兼容，且当前没有可靠的自动重命名识别需求。推迟到真实问题出现并确定匹配规则后再做。

### 9.3 远程目录：按需读取 vs 全量物化

**推荐按需读取。**

- 优点：没有远程同步、失效、搜索和存储成本；符合“不提前复制 MyTube 全量视频”。
- 缺点：MyTube 离线时其视频不可浏览，收藏页若依赖完整 Feed 仍可能找不到远程项。

备选是新增 `remote_video_cache`，只持久化远程摘要和 canonical ID。它可支持离线目录和后续搜索，但必须定义 TTL、删除、来源禁用、分页和冲突策略。已确认 Phase 1 不要求“远程源离线仍可搜索/浏览”，因此不实施；未来提出该需求时重新评审。

## 10. 安全与部署约束

- 不接受客户端任意路径；重新添加和扫描仍走现有允许根与路径重叠校验。
- 外部挂载只读是部署边界，应用不移动、重命名或删除源文件。
- 迁移快照不得放进公开静态目录；备份文件可能含播放历史、来源配置和加密凭据。
- 快照和日志不得记录远程 API key、session cookie 或 `REMOTE_SOURCE_SECRET`。
- 默认 Docker/FnOS 数据目录和挂载配置不改；仅允许为测试增加数据库/上传目录环境覆盖，生产默认路径保持不变。
- 不改中文文案体系；新增状态至少补充现有 `i18n.ts` 的中文标签。
- 不在本阶段处理 Phase 4 的全局鉴权、CSRF、完整备份 UI 和 FnOS 卸载策略；但迁移前快照是本阶段的强制门槛。

## 11. 非目标与后续触发条件

以下事项明确不在 Phase 1：

- 分类、标签、喜爱/收藏夹业务表和 API。
- Favorite JSON 的原子更新或产品语义迁移。
- 远程视频物化、跨源去重、内容哈希和多位置副本。
- 自动识别文件重命名、移动后的关系继承。
- 永久清理 missing 行、缩略图、转码文件或 jobs。
- 自动扫描调度器、持久化扫描 job、取消和进度推送。
- MyTube 下载、收藏同步、后台采集和上游写入。
- 完整备份恢复界面。

当出现“远程离线搜索”“同一作品多副本合并”“文件移动后身份必须不变”的明确需求时，再分别设计 remote cache、`media_locations` 或 ID alias；不要在本期提前添加没有调用方的表和接口。
