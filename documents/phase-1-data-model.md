# Phase 1：数据模型、迁移与恢复设计

> 日期：2026-12-25  
> 状态：D1–D4 已确认；v0→v1 已由 Phase 1A-1 实施，下列 v2 SQL 仍为待执行设计
> 完整 Phase 1 目标版本：`PRAGMA user_version = 2`；1A-1 当前支持版本：`1`
> 配套：[phase-1-architecture.md](phase-1-architecture.md)、[phase-1-implementation-plan.md](phase-1-implementation-plan.md)

## 1. 设计原则

1. `videos` 继续是本地文件索引，不变成可空的统一远程资源表。
2. 只增加扫描生命周期必需字段，不添加没有调用方的预留 JSON、UUID、哈希或多位置表。
3. 不修改现有 canonical ID、播放状态主键和收藏 JSON。
4. 不物理删除已归档来源及其视频行，避免触发 `videos.folder_id` 的级联删除。
5. 用户关系使用 canonical video ID，且不设置指向 `videos` 的外键。
6. 所有迁移必须有序、事务化、可从一致快照恢复；不提供未经验证的 down migration。

## 2. 现有表的保留范围

以下表和字段保持原语义，不在 Phase 1 重建：

- `app_state`：继续保存 `preferences.favorite_video_ids`、`lastActiveVideoId` 和其他偏好。
- `playback_state`：继续以 canonical video ID 为 `video_id` 主键；旧裸本地 ID 的读取兼容保留。
- `remote_sources`：MyTube 连接、范围和加密凭据原样保留，不复制远程视频。
- `jobs`：继续通过 `related_entity_type/id` 多态关联本地视频，不新增外键。
- `mounted_folders`：继续表示本地挂载和 Uploads；不改名、不抽成通用 source 表。
- `videos`：保留现有 `id`、`folder_id`、`source_path UNIQUE`、全部媒体字段和外键。

## 3. Phase 1 字段变更

### 3.1 `mounted_folders`

新增：

| 字段 | 类型 | 允许空 | 语义 |
|---|---|---:|---|
| `removed_at` | `INTEGER` | 是 | 用户删除/归档来源的时间；非空表示默认隐藏，不再参与 Feed |
| `last_successful_scanned_at` | `INTEGER` | 是 | 最近一次完整遍历且索引事务成功的时间，秒 |
| `last_scan_error` | `TEXT` | 是 | 最近一次扫描失败的简短错误；成功时清空 |

现有字段口径：

- `is_active`：继续控制是否参与 Feed；归档时设为 `0`，恢复时设为 `1`。
- `last_scanned_at`：保留为最近一次扫描**尝试**时间，成功或失败都更新，避免改变现有含义。
- `scan_status`：继续使用 `pending/scanning/ready/empty/error`。成功且有视频为 `ready`，完整扫描但结果为空为 `empty`，失败为 `error`。
- `mount_path UNIQUE`：保留。重新添加同一路径时复用并恢复原行。
- `auto_scan/scan_interval_minutes/max_depth`：本期不新增调度器或修改配置 API。

`removed_at` 与 `is_active=0` 同时使用：前者区分“用户移除”和将来可能存在的普通停用，后者复用现有 Feed 过滤。当前没有普通停用 API。

### 3.2 `videos`

新增：

| 字段 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `availability_status` | `TEXT NOT NULL` | `'unknown'` | `unknown`、`available`、`missing`；不表示转码状态 |
| `first_seen_at` | `INTEGER NOT NULL` | `0` | 首次入库时间，秒；旧行回填为 `indexed_at` |
| `last_seen_at` | `INTEGER NOT NULL` | `0` | 最近一次完整扫描确认该路径存在的时间，秒 |
| `missing_at` | `INTEGER` | `NULL` | 完整扫描确认缺席的时间；重新出现时清空 |

`indexed_at` 保留。为避免与 `last_seen_at` 重复，定义为**内容记录最近一次新增或因 size/mtime 变化而重建媒体信息的时间**；未变化扫描不更新它。

有效状态：

```text
DB availability_status:
  unknown    旧库迁移后尚未经过完整扫描验证
  available  最近一次完整扫描确认存在，或新扫描成功写入
  missing    最近一次完整扫描未发现该 source_path

DTO 可计算状态:
  detached   所属 mounted_folders.removed_at IS NOT NULL
```

`detached` 不写回每一行，避免归档/恢复时批量更新视频。远程 MyTube 不使用这些字段；其目录请求失败是来源错误，不是本地 `missing`。

### 3.3 索引

新增一个服务于文件夹详情、计数和 diff 的索引：

```sql
CREATE INDEX IF NOT EXISTS idx_videos_folder_availability
  ON videos(folder_id, availability_status);
```

保留现有：

- `idx_videos_folder_mtime(folder_id, source_mtime_ms DESC)`
- `idx_videos_mtime(source_mtime_ms DESC)`
- `idx_videos_playback_status(playback_status, source_mtime_ms DESC)`

Feed 仍可使用现有播放状态索引；个人库规模下不增加未经查询验证的复合索引。`mounted_folders` 行数很少，`removed_at` 过滤暂不单独建索引。

## 4. 迁移版本设计

### 4.1 版本划分

| user_version | 内容 |
|---:|---|
| `0` | 当前已发布的无版本库；可能是六表完整结构，也可能缺少后期 `ALTER TABLE` 列；全新空库也从 0 开始 |
| `1` | 当前审计确认的完整基线：六表、全部现有列和索引；只补齐结构，不改变 ID 和用户数据 |
| `2` | Phase 1 生命周期字段与索引；不重建 `videos`，不迁移收藏语义 |

拆出 v1 基线的原因是：v0 的真实结构取决于旧版本启动时执行过哪些 `ensureColumn()`。v1 必须先把“旧库实际结构”收敛为已知基线，v2 才能使用普通 `ALTER TABLE`。

### 4.2 v0 → v1：旧结构基线

迁移函数执行当前等价的幂等建表和补列：

1. `CREATE TABLE IF NOT EXISTS` 创建 `app_state`、`mounted_folders`、`videos`、`playback_state`、`jobs`、`remote_sources`。
2. 创建当前已有索引。
3. 通过 `PRAGMA table_info(videos)` 检查并补齐：
   `container`、`video_codec`、`audio_codec`、`duration_seconds`、`width`、`height`、`fps`、`thumbnail_path`、`thumbnail_sm_path`、`playback_path`、`playback_status`。
4. 保留原 `playback_status` 空值归一化为 `direct` 的兼容更新。
5. 创建 `idx_videos_playback_status`。

该步骤不得：

- 改写 `videos.id` 或 `source_path`。
- 删除任何 folder/video。
- 清空收藏、播放状态或远程来源。
- 执行 Windows folder ID 冲突删除逻辑。

`jobs.status='running' → 'queued'` 属于进程启动恢复，不是 schema 迁移。实施时从迁移函数移出，在数据库迁移完成、job worker 启动前按现有行为执行一次；`started_at`、 attempt 等未完善字段留到 Phase 4，不在本期顺手重构。

### 4.3 v1 → v2：生命周期字段

设计 SQL 如下；实际实现需由迁移执行器运行，并在之前完成备份：

```sql
ALTER TABLE mounted_folders ADD COLUMN removed_at INTEGER;
ALTER TABLE mounted_folders ADD COLUMN last_successful_scanned_at INTEGER;
ALTER TABLE mounted_folders ADD COLUMN last_scan_error TEXT;

ALTER TABLE videos ADD COLUMN availability_status TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE videos ADD COLUMN first_seen_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE videos ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE videos ADD COLUMN missing_at INTEGER;

UPDATE videos
SET first_seen_at = indexed_at
WHERE first_seen_at = 0;

UPDATE videos
SET last_seen_at = indexed_at
WHERE last_seen_at = 0;

UPDATE mounted_folders
SET last_successful_scanned_at = last_scanned_at
WHERE last_successful_scanned_at IS NULL
  AND last_scanned_at IS NOT NULL
  AND scan_status IN ('ready', 'empty');

CREATE INDEX IF NOT EXISTS idx_videos_folder_availability
  ON videos(folder_id, availability_status);
```

`user_version=2` 由迁移执行器在同一事务内设置，不重复写进迁移 SQL。

说明：

- 旧视频先标 `unknown`，不凭空声称文件仍存在；默认 Feed 对 `unknown` 的兼容规则见架构文档。
- 旧文件夹的 `last_successful_scanned_at` 只能从现有状态近似回填；无法证明历史上最后一次成功时间时，保留 `NULL` 也可以。实施时若无法确认 `scan_status` 可信，推荐不执行上述文件夹回填，避免把历史状态当成精确事实。
- 不需要 `CHECK` 约束。当前枚举也主要由应用层维护；新增约束若需重建表，不符合本期最小改动。

### 4.4 新数据库

全新空库同样从 0 开始，依次执行 v0→v1、v1→v2。不要为新库维护第二套“最新完整 schema”，否则两条路径会漂移。

1A-1 只注册并执行 v1，因此当前全新空库迁移到 `user_version=1`；v1→v2 留待 1A-2 注册。

## 5. 迁移执行与事务

执行器已落在 `backend/src/db/migrator.ts`，有序迁移位于 `migrations.ts`；`db/index.ts` 负责路径、打开数据库和调用初始化。以下流程按完整 Phase 1 的目标 `2` 描述；1A-1 将同一执行器的目标设为 `1`，高版本拒绝阈值也随之取当前已注册的最高版本。

```text
打开 SQLite
  ├─ journal_mode=WAL
  ├─ foreign_keys=ON
  └─ 读取 PRAGMA user_version
       ├─ > 2：拒绝启动，提示应用版本过旧
       ├─ = 2：不备份、不迁移
       └─ < 2：
            ├─ 在事务外生成一致性快照
            ├─ 校验快照可打开且 integrity_check=ok
            └─ 按 version 顺序执行待处理迁移
                 ├─ BEGIN IMMEDIATE
                 ├─ 结构变更/数据回填
                 ├─ PRAGMA user_version=N
                 └─ COMMIT
```

关键规则：

- 每个版本独立事务；`PRAGMA user_version=N` 必须在同一事务内设置。
- v1 的“幂等补列”只用于收敛 v0；v2 及以后不得依靠 `IF NOT EXISTS` 掩盖版本跳号。
- 迁移失败立即 `ROLLBACK`，停止应用启动，不继续监听端口。
- 若 v1 成功、v2 失败，数据库停留在 v1；下次启动从 v1 继续，并在 v2 前再做快照。不得把失败后的库当成 v2。
- `PRAGMA foreign_keys` 在事务外设置。普通 additive migration 不需要关闭外键。
- 多进程同时启动不是当前支持的部署形态；执行器可在迁移前获取写事务，但不把多实例迁移锁作为本期目标。若检测到另一个进程正在使用数据库，应避免同时启动新旧版本。

## 6. 迁移前快照与恢复

### 6.1 快照要求

仅在存在待执行迁移时创建，目标目录默认为：

```text
backend/data/backups/
```

文件名示例：

```text
mikmok-pre-v0-to-v2-20261225T123456Z-<pid>.db
```

1A-1 实际生成 `mikmok-pre-v0-to-v1-<UTC时间>-<pid>-<随机后缀>.db`，目录为当前数据库同目录下的 `backups/`；默认即 `backend/data/backups/`。快照使用参数化 `VACUUM INTO`，创建后以只读连接校验 `integrity_check=ok` 和迁移前 `user_version`。

使用 SQLite 一致性机制，而不是直接复制活动的 `mikmok.db`：

- 推荐 `VACUUM INTO`，在迁移事务外执行；或使用 better-sqlite3 的在线 backup API。
- 目标文件必须不存在，避免覆盖上一份备份。
- 快照包含已提交的 WAL 内容；不得只复制主数据库文件。
- 创建后以只读方式打开快照并执行 `PRAGMA integrity_check`，确认结果为 `ok`，同时核对 `user_version` 与迁移前版本。
- Phase 1 不自动删除历史快照，不做定时备份或远程上传；避免自动清理破坏唯一恢复点。磁盘保留策略由管理员后续制定。

### 6.2 迁移失败恢复

1. 停止 MikMok 进程，避免继续写库。
2. 保留当前数据库、WAL/SHM 和失败日志，不立即删除。
3. 定位最近一份 `pre-vN...db` 快照。
4. 将当前数据库及 WAL/SHM 移到单独的故障保留目录。
5. 复制快照为 `mikmok.db`；确认旧 WAL/SHM 不会与恢复的数据库混用（应在停止进程后移走，而不是直接删除）。
6. 启动与该快照版本匹配的应用，检查文件夹、视频、收藏、播放进度、远程来源和 jobs。
7. 保留故障库用于定位迁移失败原因。

迁移只增加字段和索引，不移动媒体文件、不上传目录、不改远程凭据。因此恢复数据库不需要恢复视频文件；但若迁移后媒体处理任务生成/覆盖了缩略图或转码产物，这些属于可重建产物，不影响原始视频。

### 6.3 应用版本回滚

不承诺“旧应用 + 新 user_version=2 数据库”可直接运行。新增列通常会被旧代码忽略，但旧代码仍会执行整目录删除再插入；若调用旧版删除挂载，还会物理删除视频行。因此需要回滚应用版本时，**同时恢复迁移前快照**，而不是只换回旧镜像。

## 7. 扫描 diff 的数据操作

设一次完整扫描得到 `scannedPaths`：

1. 对 `source_path` 相同且 size/mtime 均未变的行，只更新：
   `last_seen_at=<scanTime>`、`availability_status='available'`、`missing_at=NULL`。
2. 对 size 或 mtime 变化的行，更新源属性和媒体处理结果，并设置上述可用字段；`first_seen_at` 不变。
3. 新路径插入现有字段及 `first_seen_at/last_seen_at=<scanTime>`。
4. 同一 folder 中未出现在本次完整结果里的旧行：
   `availability_status='missing'`、`missing_at=<scanTime>`；不修改 `last_seen_at`。
5. 重新出现的 missing 行走第 1 或第 2 条，并清空 `missing_at`。
6. 整个 diff 使用一个事务。任何 SQL 错误回滚本次全部变更，上一次成功状态仍然存在。

不按标题、文件名或大小匹配旧行；不把另一个 folder 的同名文件视为同一资源。若出现 `id` 或 `source_path` 唯一约束冲突，扫描失败并回滚，由日志定位路径重叠或历史异常，不通过删除旧行解决。

## 8. 删除、归档与恢复

`DELETE /api/folders/:id` 的推荐事务：

```sql
UPDATE mounted_folders
SET is_active = 0,
    removed_at = <now>,
    updated_at = <now>
WHERE id = <folderId>
  AND removed_at IS NULL;
```

不执行 `DELETE FROM mounted_folders`，因此不会触发 videos 级联删除，也不需要把 `folder_id` 改为可空。

重新添加同一路径时：

1. 按现有规则 `realpath`、允许根和重叠校验。
2. 找到相同 deterministic folder ID / `mount_path` 的归档行。
3. 恢复 `is_active=1`、`removed_at=NULL`、名称和扫描配置（是否沿用旧配置需在实现中保持明确）。
4. 扫描并按 `source_path` 恢复视频；没有重新出现的行继续保持 missing。
5. 不批量删除归档期间的播放状态、收藏或 jobs。

本期没有“永久删除来源” API。未来若增加，必须单独定义是否清理 `videos`、媒体产物和 jobs，并继续保留或显式清理 canonical 用户关系；不能复用当前 DELETE 的物理级联语义。

## 9. 未来用户关系结构（仅设计，不在本期建表）

Phase 2 可按以下逻辑新增：

```text
categories
  id PK
  name
  sort_order
  created_at / updated_at

video_categories
  category_id  FK -> categories(id) ON DELETE CASCADE
  video_id     TEXT NOT NULL          -- canonical ID，无 videos 外键
  assignment_source TEXT              -- manual / folder_rule
  created_at / updated_at
  PRIMARY KEY (category_id, video_id)

video_likes（独立“喜爱”，与收藏夹分离）
  video_id     TEXT PRIMARY KEY       -- canonical ID，无 videos 外键
  created_at   NOT NULL               -- 第一次喜爱时间
  -- 若确认支持可增减的喜爱次数，再增加 like_count / updated_at，见下文

collections
  id PK
  name
  sort_order
  created_at / updated_at
  -- Phase 2 需用固定 ID 或 is_default 标识默认收藏夹，具体方式在 Phase 2 设计确定

collection_videos
  collection_id FK -> collections(id) ON DELETE CASCADE
  video_id      TEXT NOT NULL          -- canonical ID，无 videos 外键
  sort_order
  added_at
  PRIMARY KEY (collection_id, video_id)

tags / video_tags
  tag_id       FK -> tags(id) ON DELETE CASCADE
  video_id     TEXT NOT NULL          -- canonical ID，无 videos 外键
  PRIMARY KEY (tag_id, video_id)
```

Phase 2 迁移旧 `favoriteVideoIds` 时，应将其写入**默认收藏夹**的 `collection_videos`，按原数组下标保存 `sort_order`，并保留首次出现顺序；不得写入 `video_likes`，新 likes 初始为空。播放界面的红心对应 `video_likes`，放在更上方；五角星对应默认收藏夹收藏状态。

### 9.1 喜爱次数与排序（后续候选，不属于 Phase 1）

用户提出的后续交互是：**单击红心增加喜爱计数，长按红心减少计数，之后可按喜爱次数排序**。Phase 1 不建表、不写 API、不改播放按钮；Phase 2 详细设计时需先确认以下语义：

1. `like_count` 是“当前可增减的喜爱值”，还是“历史累计单击次数”。推荐先按**当前可增减计数**设计；若还要统计历史总点击，需另增 `lifetime_count` 或事件表。
2. 减到 `0` 时是删除 like 行，还是保留零计数行。推荐删除当前 like 关系或令查询排除 `like_count=0`，使红心状态与 `count>0` 一致；首次喜爱时间是否保留由 Phase 2 决定。
3. 长按是连续递减、每次减一，还是弹出确认后清零；长按结束不得额外触发一次单击 +1。
4. 排序范围是“喜爱列表”还是整个 Feed，以及次数相同时的次级排序。推荐 `like_count DESC, updated_at DESC` 作为喜爱列表的默认候选规则。

若确认是当前单用户、可增减计数，最小方案是在 `video_likes` 保存：

```text
like_count   INTEGER NOT NULL DEFAULT 1
updated_at   INTEGER NOT NULL
```

增加和减少必须使用原子 SQL（如 `like_count = like_count + 1`、`MAX(like_count - 1, 0)`），不能先读后写。按次数排序时对 `like_count` 建索引；排序通过 canonical `video_id` 关联本地或 MyTube 视频，不依赖 `videos` 外键。

只有需要历史流水、撤销审计、多设备事件同步或多用户各自计数时，才新增 `like_events` 或 `(user_id, video_id)` 维度。当前项目没有多用户体系，不提前引入这些结构。

所有关系表都应为 `video_id` 建普通索引，用于按视频查询；复合主键的前导列只覆盖 category/collection/tag 侧查询。

禁止：

```sql
video_id TEXT REFERENCES videos(id) ON DELETE CASCADE
```

原因不仅是本地行可能缺失，还包括 MyTube canonical ID 根本不在 `videos` 中。用户关系的生命周期应由用户显式管理，而不是由扫描、文件夹删除或远程目录刷新决定。

## 10. 来源元数据扩展原则

本期不新增 `source_url`、`platform`、`external_id` 或空的 `metadata_json` 列：

- MyTube 的作者、集合、远程路径和签名 URL 继续由适配器 DTO/缓存承载。
- 本地来源由 `folder_id + source_path` 解释。
- 未来 ingested 真正需要保存原始 URL、平台内容 ID、作者和采集任务时，再新增独立迁移；推荐使用明确列 `source_platform/source_url/external_id/published_at`，只有确实需要可变扩展字段时才增加 JSON。
- 原始 URL 与文件位置不得混成一个 `source_path`；远程资源也不应为了占用 `source_path` 而伪造本地路径。

## 11. 未来表结构重建流程

如果未来必须修改 `videos` 的 `NOT NULL`、唯一约束或外键，不能继续依赖 `ALTER TABLE ADD COLUMN`。每个重建版本应：

1. 先创建迁移前一致性快照并验证。
2. 在事务外 `PRAGMA foreign_keys=OFF`，确认没有其他写入连接。
3. `BEGIN IMMEDIATE`，创建新表并复制数据；保留原 ID、canonical 相关字段和全部用户数据。
4. 重建索引、触发器，删除旧表并重命名新表。
5. 执行 `PRAGMA foreign_key_check`；有违规即回滚。
6. 设置该版本 `user_version` 并提交。
7. 恢复 `foreign_keys=ON`，再做 `integrity_check` 和关键表行数/抽样比对。

如果复制过程中需要修改 ID 或合并重复路径，必须先有独立的冲突报告和用户确认，不能在迁移中静默删除冲突行。迁移后的应用仍不承诺向下兼容；回滚按第 6.3 节执行。
