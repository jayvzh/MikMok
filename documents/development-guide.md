# 开发指南

> 本文描述仓库**当前实际状态**，内容以 `package.json` 脚本、`backend/`、`frontend/` 代码为准。
> 规划中的能力（例如版本化迁移、备份接口）属于目标状态，见 [Phase 2 开发计划](phase-2-development-plan.md)，不要按本文以外的假设开发。

---

## 1. 环境要求

| 项目 | 要求 | 说明 |
|---|---|---|
| Node.js | `>= 22` | 根 `package.json` 的 `engines.node` 声明；Dockerfile 使用 `node:22-bookworm-slim` |
| npm | 随 Node 提供 | 仓库是 npm workspaces（`backend`、`frontend`），不使用 pnpm/yarn |
| FFmpeg / FFprobe | 建议安装 | 后端通过 `ffprobe`、`ffmpeg` 命令提取元数据、生成缩略图、执行转码；缺失时相关能力不可用 |
| Docker | 仅部署/发布需要 | 镜像构建、`stacks/docker-compose.yml`、`scripts/release` 使用 |

端口约定：后端 `5552`，前端 Vite 开发服务器 `5173`（见 `backend/src/config/env.ts`、`frontend/vite.config.ts`）。

开发本身跨平台，但 `scripts/release/*.sh` 与 `packaging/fnos/` 是 bash/Linux 脚本，发布与 FPK 打包需在 Linux/macOS 或 WSL 下进行。

---

## 2. 首次准备

```bash
npm install
```

在仓库根目录执行即可，workspaces 会同时安装 `backend` 与 `frontend` 依赖（`better-sqlite3` 为原生模块，Windows/Linux 首次安装可能需要本地编译工具链）。

环境变量文件不入库（`.gitignore` 忽略 `.env`、`.env.*`，仅保留 `*.example`），因此新克隆后需要自行创建：

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

后端环境变量（`backend/src/config/env.ts` 用 zod 校验）：

| 变量 | 默认值 | 作用 |
|---|---|---|
| `PORT` / `HOST` | `5552` / `0.0.0.0` | API 监听地址 |
| `NODE_ENV` | `development` | 影响 Cookie Secure 默认值 |
| `CORS_ORIGIN` | `http://localhost:5173` | 允许的前端来源，逗号分隔；从局域网其他设备访问开发前端时需追加该来源 |
| `MIKMOK_PASSWORD` | `changeme` | 登录口令；同时作为远程来源凭据的默认加密密钥 |
| `MIKMOK_COOKIE_SECURE` | 跟随 `NODE_ENV` | `1`/`0` 强制开启或关闭 Cookie Secure |
| `REMOTE_SOURCE_SECRET` | 回退到 `MIKMOK_PASSWORD` | MyTube 远程来源凭据加密密钥 |
| `ALLOWED_MOUNT_ROOTS` | `/mounts` | 允许挂载的根目录白名单，逗号分隔 |
| `SESSION_TTL_DAYS` | `7` | 登录会话有效期 |
| `MAX_UPLOAD_SIZE_MB` | `500` | 上传大小上限 |
| `TRANSCODE_ENABLED` | `1` | 是否启用转码任务 |

前端环境变量（`frontend/vite.config.ts` 只加载 `VITE_` 前缀）：

| 变量 | 默认值 | 作用 |
|---|---|---|
| `VITE_API_URL` | `/api` | 前端请求的 API 前缀 |
| `VITE_BACKEND_URL` | `http://127.0.0.1:5552` | 开发代理 `/api`、`/stream` 的目标 |
| `VITE_ALLOWED_HOSTS` | 空 | 自定义开发域名白名单，逗号分隔 |

---

## 3. 常用命令

根目录脚本（`package.json`）：

| 命令 | 作用 |
|---|---|
| `npm run dev` | 用 `concurrently` 同时启动后端 `tsx watch` 与前端 Vite |
| `npm run build` | 先 `tsc` 编译后端到 `backend/dist`，再 `vite build` 前端到 `frontend/dist` |
| `npm run typecheck` | 依次执行前后端 `tsc --noEmit` |
| `npm run dev --workspace backend` | 只启动后端（`tsx watch src/server.ts`） |
| `npm run dev --workspace frontend` | 只启动前端（Vite，5173） |
| `npm run typecheck --workspace backend` | 只检查后端类型 |
| `npm run start --workspace backend` | 运行已编译产物 `backend/dist/server.js`，需先 build |
| `npm run preview --workspace frontend` | 预览前端构建结果 |

说明：

- **测试**：仓库当前没有配置测试框架，也没有 `test` 脚本，`backend/`、`frontend/` 下没有测试文件。不要假定存在 `npm test`；如需引入测试，先单独评估依赖与脚本，不要直接写进文档当作已有能力。
- **Lint/格式化**：仓库未配置 ESLint/Prettier，代码风格以现有文件为准。
- **迁移命令**：没有独立迁移脚本，表结构在启动时自动应用（见第 5 节）。
- **发布**：`bash scripts/release/release.sh <version|major|minor|patch>`（要求工作区干净、`git`/`node`/`npm`/`docker` 可用），会跑 typecheck + build、同步三个 `package.json` 版本、构建并推送镜像、提交 `chore(release): vX.Y.Z` 并打 tag。`scripts/release/build-and-push.sh`、`build-and-push-test.sh` 用于单独立镜像构建与推送。
- **FNOS 打包**：打包工程在 `packaging/fnos/`，产物落在 `dist/fpk/`（该目录被 `.gitignore` 忽略）。

### 单端口运行（模拟生产）

后端在 `backend/src/app.ts` 中检测 `frontend/dist/index.html`：存在时同时托管前端静态资源并对非 `/api`、`/stream` 路径回退到 SPA。因此本地验证生产形态：

```bash
npm run build
npm run start --workspace backend
```

此时访问 `http://localhost:5552`，并确认 `CORS_ORIGIN` 与实际访问来源一致。

---

## 4. 目录结构要点

```text
backend/src/
├── app.ts              # Express 实例：CORS、JSON、路由挂载、SPA 静态托管、404/错误处理
├── server.ts           # 启动入口：初始化数据库、修复旧数据、启动任务 worker、监听端口
├── config/env.ts       # zod 校验的环境变量出口（业务代码统一从此读 env）
├── db/index.ts         # SQLite 连接 + 建表/加列/回填（启动即执行）
├── middleware/         # authGuard、errorHandler
├── routes/             # auth、videos、folders、uploads、stream、jobs、preferences、remoteSources、integrationsMytube、health
├── services/
│   ├── library/        # 扫描、视频索引、挂载目录、播放进度
│   ├── media/          # 元数据、缩略图、转码、播放策略
│   ├── jobs/           # 后台任务队列与 worker
│   ├── integrations/   # MyTube 远程来源适配
│   ├── auth/           # 口令校验、会话
│   ├── storage/        # 上传文件落盘与目录（uploads/videos、tmp、transcodes、thumbnails…）
│   ├── preferences/    # 用户偏好读写
│   └── security/       # 远程来源凭据加解密
└── utils/              # 统一响应、代理等工具

frontend/src/
├── main.tsx / App.tsx  # 入口、路由
├── api/client.ts       # 统一请求封装
├── pages/              # Feed、Favorites、Author、FolderBrowser、FolderVideos、Upload、Settings、Login
├── components/         # AppShell、BottomNav、UploadPanel
├── hooks/useAuth.tsx   # 登录态
├── store/uiStore.ts    # Zustand 状态
├── i18n.ts             # 播放/扫描/任务状态的文案映射
└── styles/             # 全局变量与样式
```

其他目录：

- `documents/`：当前开发文档；`documents/legacy/`：fork 前上游文档，仅参考。
- `stacks/docker-compose.yml`：单镜像部署示例（数据、上传、媒体三个挂载点）。
- `packaging/fnos/`：fnOS/飞牛 FPK 打包工程（manifest、wizard、cmd 脚本）。
- `scripts/release/`：版本发布与镜像构建脚本。

运行时目录（均不入库）：

- `backend/data/`：SQLite 数据库 `mikmok.db`。
- `backend/uploads/`：`videos/`（已定稿上传）、`tmp/`（上传临时文件）、`transcodes/`、`thumbnails/`、`thumbnails-sm/`。

---

## 5. 数据库与迁移约定

### 现状

- SQLite + `better-sqlite3`，数据库文件固定为 `backend/data/mikmok.db`（路径由 `backend/src/db/index.ts` 相对源码目录推导）。
- 启动时 `initializeDatabase()` 自动执行，并开启 `journal_mode = WAL` 与 `foreign_keys = ON`。
- **没有迁移框架、没有 `PRAGMA user_version` 版本记录、没有 down migration**。表结构全部写在 `backend/src/db/index.ts`：
  - `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` 建表建索引；
  - `ensureColumn()` 通过 `PRAGMA table_info` 判断后补加列；
  - 少量幂等 `UPDATE` 回填（如 `playback_status` 默认值、重启时把遗留 `running` 任务改回 `queued`）。

### 改表结构的约定

1. 直接修改 `backend/src/db/index.ts` 中的建表 SQL（用于新库），同时为该表已有库补充对应的 `ensureColumn` / 幂等回填语句。
2. 所有语句必须可重复执行：只用 `IF NOT EXISTS`、`PRAGMA` 检查、`UPDATE ... WHERE` 等幂等形式。
3. 新字段给默认值时用 `DEFAULT`，避免旧数据出现 `NULL` 触发非空约束。
4. 涉及删除列、改名、拆分表时，先评估已在运行实例中的旧数据与回滚方式，不要只依赖“删库重建”。
5. 不要手工改动 `mikmok.db` 作为交付手段；改表必须落在代码里，否则新部署环境不会有该结构。
6. 版本化迁移已由 `backend/src/db/migrations.ts`（`PRAGMA user_version` + 有序迁移数组）和 `backend/src/db/migrator.ts`（升级前 `VACUUM INTO` 快照 + 完整性校验）实现，当前支持 `user_version=1`，见 [Phase 1 数据模型与迁移设计](phase-1-data-model.md)；后续演进以 [Phase 2 开发计划](phase-2-development-plan.md) 为准并更新本文。

### 备份约定

- 数据库与上传文件分开备份：`backend/data/`（索引、播放进度、任务、远程来源配置）+ `backend/uploads/`（上传视频与派生文件）。
- 外部媒体目录（`/mounts`）由用户自行备份，应用默认只读，不在备份范围内。
- WAL 模式下运行中直接复制 `mikmok.db` 可能拿到不一致快照，应使用 SQLite 安全快照（`.backup` 命令或 `VACUUM INTO`），或先停服务再复制整个 `data` 目录（含 `-wal`、`-shm`）。
- 缩略图与转码产物可按需重建，优先级低于数据库与原始视频。
- 仓库目前**没有**备份脚本或备份接口，备份动作需手动执行；升级或改表前请先完成一次数据库快照。

---

## 6. 提交与分支规范

- 分支模型：以 `main` 为唯一长期分支；`origin` 指向 `github.com/jayvzh/MikMok`，`upstream` 指向上游 `franklioxygen/MikMok`。功能开发建议在短分支上进行后合入 `main`，不要直接向上游推送。
- 提交信息沿用现有历史风格，使用英文类型前缀 + 简短描述：
  - `feat: ...`、`fix: ...`、`docs: ...`、`chore: ...`、`chore(release): vX.Y.Z`
  - 一次提交只做一件事；混入无关格式化或重排会显著增加审阅成本。
- 提交前至少执行 `npm run typecheck`；涉及构建产物或前端路由时再执行 `npm run build`。
- 不要提交 `node_modules/`、`dist/`、`backend/data/`、`backend/uploads/`、`.env`（`.gitignore` 已覆盖，注意新增运行时目录时同步补充规则）。
- 版本号统一由 `scripts/release/release.sh` 修改三个 `package.json`，不要手工只改其中一处。
- 发布脚本会直接 `git push` 分支与 tag；未经确认不要在本地执行。

---

## 7. 文档维护规则

- `documents/` 根目录存放**当前有效文档**，是唯一应当更新的文档位置；README 的「相关文档」是统一入口，新增文档时同步加入该列表。

  | 文档 | 用途 |
  |---|---|
  | [development-guide.md](development-guide.md) | 本文：本地开发、命令、迁移与备份、提交规范 |
  | [roadmap.md](roadmap.md) | 产品定位与总体开发路线 |
  | [phase-0-audit.md](phase-0-audit.md) | 对现有代码的审计结论 |
  | [phase-2-development-plan.md](phase-2-development-plan.md) | Phase 2 实施计划与 Sprint 拆分 |
  | [mydouyin-reference-analysis.md](mydouyin-reference-analysis.md) | 外部项目技术借鉴分析 |

- `documents/legacy/` 是 fork 前上游文档的归档，**只作参考**：不新增文档、不按其中描述推断当前实现，也不要在该目录修复过期内容。
- 文档需要区分「当前状态」与「目标状态」：尚未实现的能力不得写成已有功能；涉及脚本、命令、环境变量时，必须先确认 `package.json` / 代码中真实存在。
- 改动行为（命令、环境变量、表结构、目录布局）时，同一次提交内更新本文对应章节，避免文档与代码脱节。
