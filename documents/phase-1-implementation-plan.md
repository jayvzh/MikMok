# Phase 1：实施计划与验收标准

> 日期：2026-12-25  
> 状态：已在独立 worktree 完成 Phase 1A-1；Phase 1A-2 及后续阶段未开始
> 设计依据：[phase-1-architecture.md](phase-1-architecture.md)、[phase-1-data-model.md](phase-1-data-model.md)  
> 版本目标：完整 Phase 1 为 `user_version=2`；1A-1 已实现并验证 `user_version=1`

## 1. 需求摘要

在不重写现有媒体库、不改变 canonical video ID、不复制 MyTube 全量目录的前提下，为 MikMok 增加安全迁移、扫描 diff、缺失/恢复、来源归档和按源故障隔离。Phase 1 不实现分类、喜爱/收藏夹、标签、远程物化、内容哈希或多位置模型。

## 2. 实施前工作区检查

实施每个子阶段前执行：

```powershell
git status --short
git branch --show-current
git diff -- backend/package.json package-lock.json packaging/fnos docker-compose.yml
```

本次设计记录时分支为 `main`、HEAD `9591d10`，工作区已有 Phase 0 之前/期间的依赖、Docker 和 FnOS 修改。实施时必须：

1. 先识别并保护这些既有改动，不将其混入 Phase 1 commit。
2. 不覆盖中文汉化、FnOS 配置和现有部署文件。
3. 若仍在 `main` 且工作区不干净，先由用户决定提交、暂存或使用独立 worktree；不得自动清理或回滚现有改动。
4. 若需要 worktree，推荐 `git worktree add -b codex/phase-1-resource-index ../MikMok-phase-1-resource-index`；是否创建由用户确认。
5. 每个子阶段结束运行类型检查、测试和构建；数据库迁移测试只使用临时目录。

## 3. 总体方案选择

### Option A：渐进扩展现有表与服务（推荐）

- v1 收敛旧 schema，v2 为 `mounted_folders` / `videos` 增加生命周期字段。
- 扫描改为 diff/upsert，删除来源改为归档。
- 保留 MyTube 按需读取和 canonical ID。
- 改动集中在现有数据库、扫描、视频和来源模块。

优点：迁移为 additive，风险低；兼容现有媒体产物、播放状态和收藏；实施范围可拆成独立可验证步骤。  
缺点：`videos` 仍是本地表；路径改名不能继承身份；归档来源行会长期保留。

### Option B：立即建设统一 `media_resources + media_locations + media_sources`

- 将本地和远程资源统一物化，位置、来源和内容拆表，用户关系引用统一资源。
- 可能需要重建 `videos`、迁移全部 ID 或维护 alias，并同步 MyTube。

优点：理论上更适合多位置、跨源去重和远程离线检索。  
缺点：本期没有足够的真实调用需求；迁移、双写、远程失效和 ID 兼容成本高，违背“不提前引入完整多位置模型”的约束。

**推荐 Option A。**只有 D1 明确要求 MyTube 离线目录，或近期必须解决文件移动后的身份继承时，才重新评估 Option B 的轻量变体。

## 4. 子阶段划分

### Phase 1A：迁移器、安全快照与测试地基

**目标：**任何现有 v0 数据库都能可重复、可恢复地升级到已知基线；测试绝不触碰真实数据。

**实施拆分：**1A-1 只完成迁移框架、安全快照、路径隔离和 v0→v1；v1→v2 生命周期字段属于后续 1A-2。以下清单中的 v2 内容仍保留为 1A-2 要求。

**具体改动：**

1. 在 `backend/src/db/migrations.ts` 定义有序迁移：
   - v1：现有六表、索引、`ensureColumn` 补列和 playback status 归一化。
   - v2：新增生命周期字段与 `idx_videos_folder_availability`。
2. 在 `backend/src/db/migrator.ts` 实现：
   - 读取/校验 `PRAGMA user_version`，高于目标版本时拒绝启动。
   - 每个迁移在 `BEGIN IMMEDIATE` 事务中执行，并在同一事务更新版本。
   - 失败回滚并给出明确错误。
   - 迁移前一致性快照、完整性校验和快照路径日志；日志不输出凭据。
3. 调整 [index.ts](../backend/src/db/index.ts#L34-L151)：保留 `db` / `dbConfig` 导出和现有初始化入口，将建表细节移入迁移器；默认数据库路径不变。
4. 将 `running jobs → queued` 从 schema 迁移中移出，在 [server.ts](../backend/src/server.ts#L8-L26) 的启动恢复阶段执行一次，保持现有 worker 行为。
5. 在 [env.ts](../backend/src/config/env.ts#L6-L30) 增加仅用于部署覆盖/测试的 `MIKMOK_DB_PATH`、`MIKMOK_UPLOADS_DIR`；未设置时分别使用当前 `backend/data/mikmok.db` 和 `backend/uploads`。FnOS/Docker 默认配置不改。
6. 1A-1 复用现有 `tsx` 和 Node 内置 `node:test`，未引入原计划的 Vitest/Supertest，也未改 `package-lock.json`；新增 `test` 脚本。后续 API 集成测试确有需要时再评估 Supertest。
7. 1A-1 测试 helper 为每个用例创建独立 `mkdtemp` 数据库；环境变量测试在独立子进程导入应用模块前设置临时 `MIKMOK_DB_PATH` 和 `MIKMOK_UPLOADS_DIR`。禁止使用默认用户数据库作为测试输入。

**数据库变更：**1A-1 为 v0 → v1；1A-2 再执行 v1 → v2。仅在存在待执行迁移时，在数据库同目录的 `backups/` 创建快照；默认真实路径为 `backend/data/backups/`。

**API 影响：**无。`/api/health` 的 `dbFile` 仍报告实际路径，测试中为临时路径。

**测试范围：**

1A-1 已自动化覆盖：

- 全新空库初始化到 v1；连续多版本能力通过注入的合成 v2 验证，真实 v2 迁移留待 1A-2。
- 只含早期 `videos` 字段的 v0，以及已有可空 `playback_status` 的 v0 升级。
- folder/video 行数、原始列、自定义表/列、ID、路径、收藏 JSON、播放状态、remote source 字段和 jobs 保留。
- 重复执行迁移和初始化不重复迁移、不重复备份；重复初始化不再恢复 jobs。
- 高于当前目标 v1 的数据库拒绝启动且不创建快照。
- 注入合成 v2 失败时事务回滚，数据库仍为 v1，错误不会被当成成功。
- 快照通过 `integrity_check` 和版本校验；WAL 模式下可独立打开，复制为恢复库后关键数据一致。
- 子进程验证 `MIKMOK_DB_PATH`、`MIKMOK_UPLOADS_DIR` 和 jobs 启动恢复入口。

1A-2 仍需补充：

- 全新空库依次执行真实 v0→v1、v1→v2，最终 `user_version=2`。
- 真实 v2 字段回填、索引和失败回滚断言；高版本拒绝阈值届时变为 `>2`。

**验收标准：**

- 测试中的 v0 不依赖当前开发库；所有数据库、上传目录和恢复演练均位于临时目录。未对真实 `backend/data/mikmok.db` 执行迁移。
- 1A-1 测试通过后 `PRAGMA user_version=1`，六表、全部必需列及原索引存在；1A-2 完成后目标才改为 `2`。
- 合成 v2 迁移失败后没有半列、半回填状态；v1 自身的结构/行数校验和 SQLite 完整性检查失败也会回滚。
- 已自动化完成“快照复制为恢复库 → 只读打开 → 关键数据一致”的演练；真实故障时还需按数据模型第 6.2 节移走当前库及 WAL/SHM。

### Phase 1B：扫描 diff、缺失与恢复

**目标：**重复扫描不删除重建视频行；不完整扫描不产生 missing；文件恢复后沿用原 ID 和媒体产物。

**具体改动：**

1. 在 [scanner.ts](../backend/src/services/library/scanner.ts#L45-L84) 明确区分“完整目录枚举成功”和“遍历失败”。第一版遇到目录/文件 `realpath`、`stat` 异常时向上抛出，中止本次扫描；不得返回一个看似完整的部分列表。
2. 在 [videoIndex.ts](../backend/src/services/library/videoIndex.ts#L145-L262)：
   - 用按 `source_path` 查询现有行并计算新增/未变/变化/缺失，替代 `DELETE FROM videos WHERE folder_id=?`。
   - 新增事务化 `applyScanDiff()`，写入 `first_seen_at/last_seen_at/missing_at/availability_status`。
   - 未变行不覆盖媒体字段；变化行更新源签名和处理结果。
   - 删除或停止调用 `clearFolderVideos()` 的失败清空路径。
3. 在 [mediaProcessor.ts](../backend/src/services/media/mediaProcessor.ts#L45-L130) 保留 size/mtime 未变时的复用逻辑；源内容签名变化时不得把旧 `playback_path` 当作新文件的转码结果继续使用。
4. 在 [mountedFolders.ts](../backend/src/services/library/mountedFolders.ts#L424-L465)：
   - 扫描成功、diff 提交后更新 `last_successful_scanned_at`，清空 `last_scan_error`。
   - 失败只更新 `scan_status=error`、`last_scanned_at`、`last_scan_error`，不修改视频可用性。
   - 成功空目录仍可将该文件夹旧视频标记 missing，并将状态设为 `empty`。
5. 本地 Feed 查询排除 `missing`，但不改变现有 `direct/ready` 播放条件；文件夹查询保留 retained 行并返回可用性。
6. 在 [i18n.ts](../frontend/src/i18n.ts#L1-L42) 补充 `error`、缺失/已归档等中文标签；[FolderBrowser.tsx](../frontend/src/pages/FolderBrowser.tsx#L225-L247) 和 [FolderVideos.tsx](../frontend/src/pages/FolderVideos.tsx#L33-L77) 以最小改动显示可用/缺失数量与状态，缺失项不显示为可正常播放。

**数据库变更：**使用 Phase 1A 的四个视频字段；不新增扫描 job 或扫描运行表。

**API 影响：**

- 视频/文件夹 DTO 增加 `availabilityStatus`、`missingAt` 等可选字段。
- Feed 不再返回 missing；文件夹管理详情默认返回全部 retained 行（含 missing），并提供总数/缺失数，便于最小管理界面展示。
- `videoCount` 统计非 missing 的 retained 视频（含待转码、处理中和失败项），另返回 `missingVideoCount`，不破坏响应壳。

**测试范围：**

- 首次扫描 N 个文件；第二次无变化扫描：行数和 `videos.id` 不变，`first_seen_at/indexed_at` 不变，媒体字段不被清空。
- 修改 size/mtime 后更新元数据，且不复用旧播放产物。
- 新增文件只插入新行。
- 删除一个文件并完整扫描：仅该路径变 missing，其他行 ID、状态和关系不变。
- 恢复同一路径：清除 missing，原 ID、播放状态和收藏关系仍可读取。
- 根目录不可读、子目录读取失败、扫描中 stat 失败：旧行和旧可用性完全不变，文件夹为 error。
- 空目录完整扫描：全部旧行 missing，而不是物理删除。
- SQL diff 失败：整个事务回滚。

**验收标准：**

- 重复扫描前后视频主键集合完全一致。
- 任何扫描异常都不会调用整目录清空。
- missing 行及其 `folder_id`、媒体字段、jobs 保留。
- 恢复后无需重新建立播放状态或收藏 ID。
- 外部测试媒体目录中的文件不会被移动、改名或删除；测试只操作临时副本。

### Phase 1C：来源归档、重新添加与 ID 兼容

**目标：**删除挂载不触发级联；同路径恢复可找回旧索引；旧 ID 和异常输入行为明确。

**具体改动：**

1. 将 [mountedFolders.ts](../backend/src/services/library/mountedFolders.ts#L228-L246) 的 DELETE 物理删除改为归档更新：`is_active=0`、`removed_at=now`；Uploads 保护规则不变。
2. [listFolders](../backend/src/services/library/mountedFolders.ts#L173-L181) 默认过滤 `removed_at IS NOT NULL`；直接按 ID 查询普通管理接口时同样排除归档来源。
3. [createFolder / insertMountedFolder](../backend/src/services/library/mountedFolders.ts#L196-L225) 对同路径归档行执行恢复，而不是插入冲突或创建重复记录；重新校验允许根和与活动来源的路径重叠。归档行不参与普通重叠检查；若恢复归档来源时与活动来源重叠，则返回 409 并保持归档状态。
4. 修改 [mediaLibrary.ts](../backend/src/services/library/mediaLibrary.ts#L56-L87) 和 [videoIndex.ts](../backend/src/services/library/videoIndex.ts#L215-L243) 的查询方法：
   - Feed 只包含未归档、启用且非 missing 的来源。
   - 直接 ID 详情/状态查询与 Feed 资格分离，避免为了保存进度而要求资源仍在 Feed。
   - stream 对 missing/归档资源返回明确的 `FILE_MISSING` 或 `VIDEO_UNAVAILABLE`，不读取任意客户端路径。
5. 移除 [migrateLegacyFolderIds](../backend/src/services/library/mountedFolders.ts#L379-L413) 冲突分支中的 `DELETE FROM videos` / `DELETE FROM mounted_folders`。遇到 canonical ID 冲突时回滚并抛出可诊断错误，保留双方数据。
6. 加固 [videoIds.ts](../backend/src/services/integrations/videoIds.ts#L22-L62)：捕获畸形 `decodeURIComponent`，由 [videos.ts](../backend/src/routes/videos.ts#L66-L125)、[stream.ts](../backend/src/routes/stream.ts#L47-L66) 等入口转换为 `400 INVALID_VIDEO_ID`；旧裸 ID 继续接受。
7. 不批量改写 `playback_state.video_id` 和 favorite JSON；保留播放状态读取时的旧裸 ID 回退。

**数据库变更：**使用 `removed_at`；不新增 canonical ID 映射表。

**API 影响：**

- DELETE 响应仍为 `{ id, removed: true }`，但语义为“从资源库视图移除并保留索引”。
- 同路径重新添加由可能的 409 变为恢复成功。
- 归档文件夹默认不再出现在 `/api/folders`。
- 详情对 missing/归档资源的可见性按 D3 实现；流 URL 和进度接口本身不变。
- 畸形 canonical ID 从潜在 500 改为受控 400。

**测试范围：**

- 删除挂载后 folder 行和 videos 行仍在，`removed_at` 非空，Feed/默认列表不包含它们。
- 删除前后 playback_state、favorite JSON、jobs 数量和 ID 不变。
- 重新添加同一路径后原 folder ID、video ID 和用户状态恢复。
- Uploads 仍不能通过 DELETE 删除。
- Windows legacy folder ID 冲突不会删除数据；该测试可直接构造冲突行，不必只在 Windows 运行。
- `local:<编码>`、旧裸 hash、`mytube:<source>:<video>`（含冒号、Unicode、斜杠）往返一致。
- 畸形 `%` 编码返回 400；不存在的合法 ID 返回 404。
- 旧裸 ID 的播放次数、续播位置和收藏规范化结果不变。

**验收标准：**

- 测试数据库可直接断言“删除挂载”后没有任何 video 行因外键级联消失。
- 不发生用户关系表或 JSON 的重写。
- 重新添加不会因 `mount_path` 唯一约束失败。
- 所有旧 canonical ID 回归通过。

### Phase 1D：统一来源描述与 MyTube 故障隔离

**目标：**让本地、Uploads、MyTube 在 DTO 和能力语义上一致，但不引入通用插件框架。

**具体改动：**

1. 在现有来源/ID 模块中定义 `SourceKind`、`MediaSourceDescriptor`、能力矩阵和适配器输入输出类型；不新建动态插件目录。
2. 由 `mounted_folders` 映射 `local_mount` / `upload`，由 `remote_sources` 映射 `mytube`；Uploads 继续使用受保护系统 ID 判定。
3. 给本地 Feed/详情 DTO 增加 `sourceKind`、`sourceId`，保留 `folderId`、`remoteSourceId` 等现有字段；MyTube DTO 增加 `sourceKind: "mytube"`。
4. 在 [mytubeAdapter.ts](../backend/src/services/integrations/mytubeAdapter.ts#L229-L236) 将 `Promise.all` 改为逐来源 `allSettled`，返回成功视频和失败来源摘要；保留现有 30 秒缓存、范围过滤和代理逻辑。
5. 在 [videos.ts](../backend/src/routes/videos.ts#L50-L64) 合并成功来源，在 Feed `meta` 中返回可选 `sourceWarnings`，例如 `sourceId/name/code`；不得包含 baseUrl 凭据、API key 或 cookie。
6. 不实现 MyTube 下载、收藏同步、上游分页、搜索转发或后台采集；不为 ingested 建空表/空适配器。

**数据库变更：**无。

**API 影响：**

- 响应字段均为新增，旧字段不变。
- 单源失败时其他 MyTube 源和本地视频仍返回；以前是全部远程视频为空。
- `sourceWarnings` 是可选 meta，前端可暂以非阻塞提示展示，不改变播放器主流程。

**测试范围：**

- 两个 MyTube source 中一个 reject，另一个和本地结果仍存在，meta 只含失败源且无敏感信息。
- 全部 MyTube 源失败时本地 Feed 仍成功。
- MyTube 视频不写入 `videos`，remote source 配置和收藏/播放 ID 不受影响。
- Uploads 与普通目录的 `sourceKind` 正确；MyTube canonical ID 不变。
- 远程视频详情/流失败不会把任何本地资源标为 missing。

**验收标准：**

- 单源故障测试不再出现“一个来源失败、全部远程为空”。
- 数据库 `videos` 行数在 MyTube 列表请求前后不变。
- 现有远程作者、集合、缩略图和流代理路由不需要改变 URL。

### Phase 1E：全量回归与发布检查

**目标：**确认可交付、可回滚，不把计划状态当成测试结果。

1. 运行后端测试、backend/frontend typecheck、根构建。
2. 使用临时媒体目录执行手工冒烟：新增、重复扫描、删除文件、恢复、删除/重新添加挂载、上传、播放进度和收藏。
3. 验证 MyTube 正常读取及单源失败；若无真实 MyTube 测试环境，以适配器 fixture/模拟上游完成集成测试，并明确未做真实上游验收。
4. 检查 Docker/FnOS 文件无意外变化；用默认路径配置启动时确认数据库路径仍是原有位置。
5. 记录实际迁移版本、备份位置、测试命令和结果；不修改 roadmap 中尚未完成功能的状态。
6. 发布前保留旧镜像版本和迁移前快照；升级后检查 `/api/health`、文件夹扫描、Feed、详情、Range 流、缩略图、进度和收藏。

**验收标准：**

- `npm test --workspace backend`、`npm run typecheck`、`npm run build` 全部退出码 0。
- 无真实用户数据库被测试改写，无原始媒体文件被移动或删除。
- 所有 Phase 1A–1D 的二值验收项有测试或明确手工证据。
- 已知限制（路径改名、远程离线不可浏览、旧版应用回滚需恢复快照）写入交付说明。

## 5. 测试体系设计

### 5.1 依赖与隔离

推荐 **Vitest + Supertest**：

- Vitest 适合 TypeScript、ESM 和现有服务的 mock，可注入扫描/媒体处理器故障。
- Supertest 可直接验证 Express 路由、状态码、响应 meta 和编码后的视频 ID。
- 测试媒体处理时 mock `mediaProcessor`，避免单元/集成测试依赖真实 FFmpeg；另保留少量手工真实播放冒烟。

备选是 Node 内置 test runner + `tsx` + 临时 HTTP 服务，依赖更少，但 ESM mock、模块隔离和 Express 集成需要更多自建代码。当前仓库没有测试基础，推荐 Vitest 以减少测试设施的长期维护成本。

每个测试套件必须：

- 使用 `mkdtemp` 创建独立 DB、uploads 和媒体根目录。
- 在动态导入数据库/服务前设置路径环境变量。
- 使用合成 v0 fixture，不复制真实用户数据库。
- 清理临时目录；若测试失败需保留现场，则输出临时路径而不是自动删除证据。
- 禁止将 `backend/data`、真实 `backend/uploads` 或用户 `/mounts` 作为测试路径。

### 5.2 最小测试文件建议

```text
backend/src/db/migrator.test.ts
backend/src/services/library/scanLifecycle.test.ts
backend/src/services/library/videoIdentity.test.ts
backend/src/routes/feedSources.test.ts
backend/src/routes/folders.test.ts
backend/src/test/helpers.ts
```

不为每个简单函数单独建测试文件；以迁移、扫描生命周期和 API 契约为中心组织。

## 6. API 兼容性汇总

| API | 计划变化 | 兼容性 |
|---|---|---|
| `GET /api/videos/feed` | 排除 missing/归档；增加来源/可用性字段和可选 warnings | 旧 ID、URL、排序不变；`hasMore` 仍为 false |
| `GET /api/videos/:id` | 可返回 retained missing；增加字段 | 正常资源响应保持兼容 |
| `GET /api/folders` | 默认隐藏归档；增加来源和计数 | 旧字段保留 |
| `POST /api/folders` | 同路径归档行可恢复 | 比当前更宽松，需防止路径校验绕过 |
| `DELETE /api/folders/:id` | 物理删除改为归档 | 响应不变，数据库保留 |
| `GET /api/folders/:id/videos` | 可包含 missing 和状态 | 旧客户端会收到更多 retained 行，因此需同步最小 UI 或按确认口径加过滤参数 |
| `POST /api/videos/:id/play|progress` | 不要求资源仍在默认 Feed | URL/请求体不变 |
| `/stream/:id`、thumbnail | 缺失时明确报错 | 正常文件行为不变 |
| `/api/preferences` | 不改结构，只补 ID 解析健壮性和回归测试 | favorite JSON 保持原样 |
| MyTube 作者/集合/远程配置 | 不改路由 | 仅 Feed 聚合的失败隔离变化 |

## 7. 风险与回滚

| 风险 | 影响 | 预防/回滚 |
|---|---|---|
| v0 实际结构存在未覆盖的历史变体 | 迁移失败或缺列 | v1 使用 table_info 补列；测试早期/完整两种 v0；失败即停并恢复快照 |
| 快照占用磁盘空间或备份失败 | 无法安全升级 | 迁移前检查错误并中止；`VACUUM INTO` 失败不执行迁移；管理员预留空间 |
| 迁移部分成功后进程退出 | 数据库停留中间版本 | 每版本事务和 user_version 原子提交；从已提交版本继续，或恢复迁移前快照 |
| 旧应用启动后再次整目录删除/物理删除 folder | 丢失新可用性和索引行 | 回滚镜像时同时恢复快照；禁止新旧版本长期共用同一 DB |
| 挂载短暂离线时继续显示旧 Feed | 播放仍可能失败 | 保留最后已知索引并显示扫描错误；stream 返回 FILE_MISSING；不在扫描失败时标 missing |
| 完整扫描后文件确实被删除 | 默认 Feed 不再显示 | 行和用户关系保留；恢复路径后自动清除 missing |
| 路径改名/移动 | 新 ID，旧关系不跟随 | 明确为已知限制；不在本期猜测性合并，后续用 alias/稳定 ID 解决 |
| 归档行和媒体产物累积 | 数据库/磁盘缓慢增长 | 本期提供保留语义；永久清理和产物 GC 留到 Phase 4，不自动删除 |
| 测试误连真实 DB/上传目录 | 用户数据被测试破坏 | 临时路径、导入前环境覆盖、路径断言和合成 fixture；禁止真实库作为输入 |
| 工作区已有部署改动被覆盖 | 中文/依赖/FnOS 回归 | 实施前检查并隔离 diff；不编辑无关部署文件 |

## 8. 验证命令与发布证据

实施完成后以实际输出为准，至少执行：

```powershell
npm test --workspace backend
npm run typecheck
npm run build
```

**1A-1 实际验证（2026-12-25）：**

- `npm test --workspace backend`：10 项通过、0 项失败；测试文件为 `backend/tests/migrator.test.ts` 与 `backend/tests/videosFeed.test.ts`。
- `npm run typecheck`：后端和前端均通过。
- `npm run build --workspace backend`：通过；随后完整 `npm run build`（后端 + 前端）也通过。
- 合成 v0 fixture 的 `user_version=0`；迁移后为 `1`，`integrity_check=ok`、`foreign_key_check=[]`，关键 ID、行数和原始列逐行比对通过。
- 快照独立只读打开并复制为恢复库验证通过；WAL 已提交数据包含在快照中。测试临时目录在结束后删除，未记录真实凭据。

迁移和恢复证据需记录：

- v0 fixture 的 `user_version`、表行数和关键 ID 校验。
- 升级后版本：1A-1 为 `user_version=1`，1A-2 完成后为 `2`；两阶段均要求 `integrity_check=ok`、`foreign_key_check` 无意外违规。
- 快照文件可独立打开。
- 扫描测试中旧/新 ID 集合、missing 状态和恢复结果。
- 测试使用的临时根目录，不记录任何真实远程凭据。

## 9. 已确认决策

### D1：MyTube 是否需要离线浏览/搜索？

**已确认：否。**继续按需读取，不新增 remote cache。未来若提出离线需求，需另行设计远程缓存、失效和来源删除策略。

### D2：现有 Favorite 如何映射？

**已确认：迁移到默认收藏夹，而不是 likes。**Phase 2 保留全部 canonical ID 和原数组顺序，将其写入默认收藏夹的 `collection_videos`；新 `video_likes` 初始为空。

播放界面同时区分两个动作：

- **五角星：收藏到默认收藏夹。**
- **红心：喜爱，位置放在比五角星更上方。**

Phase 1 只记录该产品决策，不迁移 favorite JSON，也不提前实施 Phase 2 的按钮和表。“单击红心 +1、长按 -1、按喜爱次数排序”一并列为 Phase 2 候选，具体计数语义见数据模型第 9.1 节。

### D3：missing / 已归档来源的直接详情是否可见？

**已确认：保留最小详情并返回 `availabilityStatus`，禁止流播放；归档来源可隐藏绝对路径。**这样 Phase 2 的喜爱/收藏页面能解释“内容缺失”，而不是无故消失。

### D4：文件夹 `videoCount` 如何计数？

**已确认按推荐执行：**`videoCount` 只统计**未被标记为 missing 的 retained 视频**，包括待转码、转码中和处理失败的视频；已确认缺失的文件不计入，另由 `missingVideoCount` 统计。归档文件夹默认不展示。

例如某次完整扫描前有 10 个 retained 视频，其中 2 个确认文件已删除，则 `videoCount=8`、`missingVideoCount=2`。若另外 3 个仍在等待转码，它们仍计入 `videoCount`。

## 10. RALPLAN-DR 评审记录

### Principles

- 最小改动：不重建 `videos`，不引入通用 registry、队列或新服务。
- 数据安全：先快照和测试，再迁移；扫描失败不清空，用户关系无级联。
- 身份兼容：保留 local/mytube canonical ID 和旧裸 ID。
- 可验证：每个子阶段以可执行测试和明确状态断言验收。
- 不越界：Phase 2 表只记录依赖原则，不提前创建。

### Decision drivers

1. 现有真实用户数据和旧 ID 的安全。
2. NAS 挂载不稳定时的索引稳定性。
3. 小型 NAS 上的实现/维护成本。
4. 后续分类、喜爱、收藏和搜索的跨来源兼容。

### Architect challenge

最强反方意见：软归档虽然避免表重建，却保留了已删除来源和旧路径，且 `videos.folder_id` 的数据库级联风险仍在；未来任何遗漏的物理 DELETE 都可能再次删行。若该风险不可接受，就应在本期把 `folder_id` 改为可空并 `ON DELETE SET NULL`，但这需要高风险表重建。

取舍：当前应用只有一个 folder DELETE 入口，可通过代码、测试和“不物理删除”约束封住；相比立即重建表，软归档更小且可恢复。未来增加永久清理时必须重新审查所有删除路径。另一个矛盾是“扫描失败保留旧索引”与“避免展示不可播放内容”：本期选择保留最后已知索引并暴露扫描错误，而不是把临时故障误判为永久 missing。

### Critic verdict

| 维度 | 结果 | 说明 |
|---|---|---|
| 方案与原则一致 | 通过 | Option A 未引入远程物化和多位置模型 |
| 备选方案公平比较 | 通过 | 统一模型和稳定 UUID 的适用条件已说明 |
| 风险有对应措施 | 通过 | 迁移、回滚、旧版降级和测试隔离均有具体动作 |
| 验收标准可二值验证 | 通过 | 以 ID 集合、行数、状态、HTTP 状态和命令退出码验证 |
| 实施定位具体 | 通过 | 已落到现有文件和函数；测试为新增文件 |
| 验证步骤可执行 | 通过 | 提供测试命令、故障注入和数据断言 |

**结论：D1–D4 已按用户决策定稿；在现有工作区改动得到隔离确认后，可进入 Phase 1A。**

保留意见：`last_successful_scanned_at` 从旧 `scan_status/last_scanned_at` 回填只能得到近似值，因此数据模型中允许不回填；另外，若真实 v0 还存在审计未覆盖的手工表结构，v1 测试 fixture 不能替代迁移失败时的快照恢复。

### ADR

- **Decision**：采用 additive v1/v2 迁移、路径哈希 canonical ID、扫描 diff/upsert、missing 软标记、挂载软归档和 MyTube 按需只读适配。
- **Drivers**：用户数据安全、旧 ID 兼容、NAS 临时离线容忍、最小迁移风险。
- **Alternatives considered**：立即统一 media resources/locations（暂缓）；立即切换稳定 UUID/alias（暂缓）；MyTube 全量缓存（D1 已确认不做）。
- **Consequences**：Phase 2 可围绕 canonical ID 建跨来源关系；但本地改名仍会产生新 ID，归档来源和 missing 行会保留，永久清理需后续设计。
- **Follow-ups**：Phase 2 关系表、旧 Favorite → 默认收藏夹的有序迁移、独立 likes 与“上方红心 / 五角星收藏”UI、统一 Feed cursor；Phase 4 永久清理、产物 GC、持久化扫描 Jobs 和完整备份策略。
