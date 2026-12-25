<p align="center">
  <img src="frontend/src/assets/images/logo.png" alt="MikMok Logo" width="200" height="200" />
</p>

# MikMok

MikMok 是一个面向本地硬盘和 NAS 视频库的自托管短视频应用。它默认直接进入类似 TikTok 的全屏播放流，让你可以用移动端优先的方式浏览挂载目录、上传内容和已处理的视频。

它现在也可以把远程 [MyTube](https://github.com/franklioxygen/MyTube) 后端作为只读来源接入，把本地库和远程库合并到同一个 Feed 中，并通过 MikMok 代理远程视频流、缩略图和作者头像。

<p align="center">
  <img width="407" height="720" alt="MikMok 预览" src="https://github.com/user-attachments/assets/5839c494-6f07-4345-a1c8-2a57a1c60058" />
</p>


## 功能特点

- 全屏竖屏 Feed，支持上下滑动切换视频
- 支持暂停、静音、倍速、收藏和信息卡操作
- 刷新页面后可恢复上次观看的视频和播放进度
- 支持挂载本地或 NAS 目录，并扫描写入持久化 SQLite 索引
- 支持上传视频到内置 `Uploads` 来源
- 支持连接一个或多个远程 MyTube 后端，并把远程视频并入同一个 Feed
- 已具备基础媒体处理链路，包括元数据、缩略图和转码任务
- 支持 Docker 部署，适合 NAS 和家庭服务器场景

## 项目结构

- `frontend/`：React + Vite 前端
- `backend/`：Express + SQLite API 与媒体服务
- `documents/`：当前开发文档；`documents/legacy/` 为 fork 前的上游文档（仅作参考）
- `stacks/`：Docker Compose 示例
- `scripts/release/`：镜像构建与发布脚本

## 开发

- **环境要求**：Node.js >= 22、npm；建议安装 FFmpeg/FFprobe（元数据提取、缩略图与转码依赖）
- **首次准备**：在根目录执行 `npm install`（npm workspaces，会同时安装前后端依赖）；按需把 `backend/.env.example`、`frontend/.env.example` 复制为 `.env` 并调整配置
- **启动开发环境**：`npm run dev`，后端 API 在 `http://localhost:5552`，前端 Vite 开发服务器在 `http://localhost:5173`
- **构建 / 类型检查**：`npm run build`、`npm run typecheck`

环境变量、目录结构、数据库与迁移约定、提交规范等完整说明见 [开发指南](documents/development-guide.md)。

## Docker 部署

### 飞牛 fnOS（FPK 安装包）

仓库包含 fnOS 打包工程（`packaging/fnos/`），构建产物位于 `dist/fpk/fn-mikmok-<版本>-fnos-all.fpk`。

1. 打开飞牛「应用中心 → 手动安装」，选择 `.fpk` 安装包，按向导设置：
   - **Web 访问端口**：默认 `5552`，如被占用可改为其他端口
   - **访问密码**：必填（6-64 位），同时作为 MyTube 远程来源凭据的加密密钥
   - **媒体目录**：NAS 上的视频文件夹绝对路径（如 `/vol1/1000/Video`），会只读挂载到容器 `/mounts`；留空则使用应用数据目录下的 `media` 文件夹
   - **时区**：默认 `Asia/Shanghai`
   - **高级选项**：自动转码、单个上传文件上限、登录会话有效期
2. 安装完成后从飞牛桌面打开「MikMok」。首次启动会自动扫描 `/mounts`，`Folders` 页面里填写的是容器内路径（如 `/mounts/travel-shorts`）。
3. 应用数据（SQLite 索引、观看进度、上传视频、缩略图与转码产物）保存在应用数据目录；修改端口、密码、媒体目录等配置后容器会自动重建生效；卸载时可选择保留或删除数据，外部媒体目录不会被删除。

### Docker Compose

```bash
docker compose -f stacks/docker-compose.yml up -d
```

常见容器挂载路径：

- 数据目录：`/app/backend/data`
- 上传目录：`/app/backend/uploads`
- 外部媒体根目录：`/mounts`

## 相关文档

### 当前文档

- [开发指南](documents/development-guide.md)
- [开发路线](documents/roadmap.md)
- [Phase 2 开发计划](documents/phase-2-development-plan.md)
- [mydouyin 技术借鉴分析](documents/mydouyin-reference-analysis.md)

### 上游历史文档（fork 前，仅作参考）

- [上游文档说明](documents/legacy/README.md)
- [系统设计](documents/legacy/system-design.md)
- [API 文档](documents/legacy/api-endpoints.md)
- [快速开始](documents/legacy/getting-started.md)
- [目录结构](documents/legacy/directory-structure.md)
- [MyTube 连接指南](documents/legacy/zh/mytube-connection.md)
