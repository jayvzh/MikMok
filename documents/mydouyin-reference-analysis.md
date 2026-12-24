# MikMok — MyDouyin 技术与交互借鉴分析

> 分析对象
>
> - 当前项目：MikMok（React + TypeScript + Vite + Express + SQLite + HTML5 Video）
> - 参考项目：MyDouyin（Go + MyGo 原生多平台客户端，`references/MyDouyin-main`）
>
> 分析范围：短视频播放器交互、Feed 调度、分类与内容组织、缓存与性能、跨设备能力。
>
> 本文只做分析与规划，不修改业务代码。

---

## 0. 结论速览

| 方向 | 结论 | 主要理由 |
|------|------|----------|
| 播放器交互 | 借鉴交互语义和状态机，不搬代码 | MyDouyin 短视频交互在 iOS / MyGo 原生层；MikMok 是 HTML5 Video，只能重写 |
| Feed 三卡舞台 | 现有实现已等价于 MyDouyin 的三槽位环 | `Feed.tsx` 的 keyed 三卡 + `preload` 已形成 prev/current/next 三槽，缺的是激活时机与显式释放 |
| 预加载 / 分页 | 优先补“详情与进度预取 + 下一页提前请求” | 目前 Feed 一次性返回全量、`hasMore=false`，大库和弱网会吃亏 |
| 喜爱 / 收藏 / 历史 | 这是最值得先补的产品缺口 | MikMok 只有前端数组式“收藏”，没有历史列表、没有喜欢/收藏区分 |
| 本地分类 | 值得做，但必须独立建表 | `videos` 表在每次重扫时会被整目录 delete+insert，元数据不能挂在 `videos` 行上 |
| 缓存与性能 | 借鉴预算与预取策略，不引入分块代理缓存 | 本地/NAS 直读磁盘，24/64 MiB 代理缓存收益低；远程 MyTube 弱网缓存放 Phase 3 |
| 跨设备 | MikMok 服务端本身就是跨设备中心 | 不需要伴侣服务、WebDAV 账号同步；补历史列表、进度可靠性、数据导出即可 |
| 许可证 | 只借鉴设计，不直接复制代码 | MyDouyin 为 Apache-2.0 + 多项第三方 NOTICE；MikMok 目前根目录没有 LICENSE |

---

## 1. 背景、约束与许可证

### 1.1 技术栈差异

| 维度 | MikMok | MyDouyin |
|------|--------|----------|
| 客户端 | 浏览器（React 19 + Vite + HTML5 `<video>`） | iOS（AVFoundation）、桌面（MyGo 原生）、Android/TV（原生 Go 内核） |
| 服务端 | Node.js + Express + SQLite（`better-sqlite3`） | Go 内置 core + 本地媒体代理；另有 Web 网关与无头伴侣 |
| 媒体播放 | `/stream/:id` HTTP Range + 按需 ffmpeg 转码为 H.264/AAC MP4 | 原生解码器；自研 DASH/FLV/TS 解析、回环代理、HLS（webclient 使用 hls.js） |
| 状态存储 | SQLite 表 + `app_state` JSON 键值 | 本机 JSON 文件（`hub.json`、`local-videos.json`、`settings.json` 等）+ 平台账号云同步 |
| 部署形态 | 单容器 Web 应用，局域网多设备直接访问 | 桌面应用 + 手机/TV 客户端 + 可选 Docker 伴侣 |

结论：MyDouyin 的播放器内核、解码管线、原生手势层、伴侣同步都不可直接移植；**可移植的是交互规则、调度策略、状态机、数据结构与预算控制方法**。

### 1.2 许可证与代码复用边界

- MyDouyin 根目录 `LICENSE` 为 **Apache License 2.0**；`NOTICE` 声明 Copyright 2026 margbug01，并列出第三方内容：
  - YourOwn Live（MIT）：`internal/live`、`internal/bili`、`internal/dy` 中部分多平台直播/弹幕/匹配代码。
  - moejs（Apache-2.0，内含 Unicode/ICU/V8/BSD 等声明）。
  - hls.js（Apache-2.0）：`internal/webclient/static/hls.min.mjs`，附带 `hls.LICENSE.txt`。
- 若复制 MyDouyin 的具体代码（即使只复制几十行算法）：
  - Apache-2.0 要求保留版权声明、许可证文本与 `NOTICE`，修改过的文件需注明变更；
  - 涉及 MIT 部分需保留 MIT 版权与许可声明；
  - 需逐文件确认是否有额外声明。
- MikMok 当前仓库根目录**没有 LICENSE 文件**。在引入任何外部代码前，应先明确 MikMok 自身许可证并补齐 `LICENSE` / `NOTICE`。
- 本文所有建议均为**按设计思路在 TypeScript/React/Express 中重新实现**，不复制 Go/Swift/JS 源码；唯一接近“可抄”的是 MyDouyin `webclient/static/*.js`（Apache-2.0），但它是面向长视频/剧集的通用播放器，与 MikMok 短视频 Feed 场景差异大，也不建议直接拷贝。
- 另外，`references/MyDouyin-main` 目前**未在 `.dockerignore` 中排除**，建议将 `references` 加入 `.dockerignore`（以及构建排除），避免参考仓库进入镜像和发布包。

### 1.3 阶段命名说明

仓库现有 `documents/legacy/mytube-integration-design.md` 中的 Phase 1–4 专指 MyTube 集成。本文的 Phase 2 / Phase 3 指 MikMok 自身迭代阶段：

- **Phase 1**：当前已落地原型 + MyTube 集成安全基线（登录、CSRF、远程源配置保护）。
- **Phase 2**：播放体验、Feed 调度、个人内容组织（喜欢/收藏/历史/分类）、本地缓存与稳定性增强。
- **Phase 3**：跨设备备份同步、弱网/远程流优化、高级交互与 PWA 离线能力。

两者不冲突，可与 MyTube 集成并行。

---

## 2. MikMok 当前已有实现盘点（避免重复开发）

| 能力 | 状态 | 位置 | 说明 |
|------|------|------|------|
| 三卡舞台（上一条/当前/下一条） | 已有 | `frontend/src/pages/Feed.tsx` L478–505 | keyed 渲染，天然形成三槽 |
| 仅当前卡播放，邻卡预加载 | 已有 | `Feed.tsx` L221–296 | 当前 `preload="auto"`，邻卡 `metadata`；下一卡 700ms 后升为 `auto`（L718–748） |
| 上滑/下滑/滚轮/方向键切换 | 已有 | `Feed.tsx` L785–957, L959–982 | 仅按距离阈值 72px，无速度判定 |
| 横向拖动调进度 | 已有 | `Feed.tsx` L824–865, L891–911 | 独有交互，MyDouyin 无对应 |
| 单击暂停/显示控制 | 部分 | `Feed.tsx` L1413–1449 | 控制栏隐藏时第一次点击只显示控制栏，不暂停 |
| 双击喜爱 | 缺失 | — | 只有右侧收藏按钮（L1350–1359） |
| 长按 2 倍速 | 缺失 | — | — |
| 纯净模式（清屏） | 部分 | `Feed.tsx` L625–653；`BottomNav.tsx` L55–58 | 仅 5 秒自动隐藏，非显式模式，无持久化 |
| 画面缩放 | 缺失 | `global.css` L710–715 | 固定 `object-fit: cover` |
| 倍速 | 已有 | `Feed.tsx` L87, L1374–1411；`FeedStageCard` L264–273 | 0.5–2x，服务端持久化 |
| 播放状态持久化（次数/续播位置） | 已有 | `backend/src/services/library/playbackState.ts` | `playback_state` 表，跨设备天然共享 |
| 恢复上次视频与位置 | 已有 | `Feed.tsx` L452–468, L1184–1206；`uiStore.ts` L284–291 | `lastActiveVideoId` + `resumePositionSeconds` |
| 进度上报 | 已有 | `Feed.tsx` L668–716, L1273–1317 | 每 5 秒、暂停、卸载、`pagehide` beacon |
| 收藏 | 已有（偏弱） | `uiStore.ts` L337–344；`Favorites.tsx` | 存于 `preferences.favoriteVideoIds`，前端过滤 `/videos/feed` |
| 喜欢 / 历史 / 分类 / 标签 | 缺失 | — | `documents/legacy/system-design.md` 仅做了 `tags` 设计，未落地 |
| 文件夹浏览 / 作者页 / 远程源 | 已有 | `FolderBrowser.tsx`、`FolderVideos.tsx`、`Author.tsx`、`mytubeAdapter.ts` | MyTube 远程视频已并入 Feed |
| 缩略图生成与缓存 | 已有 | `thumbnailService.ts`、`videos.ts` L127–199 | 双尺寸 JPG，`sendFile` 默认 ETag/Last-Modified，无长缓存头 |
| 流播放 | 已有 | `backend/src/routes/stream.ts` | Range、ETag、`Cache-Control: private, max-age=120` |
| 转码 | 已有 | `transcodeService.ts`、`jobService.ts`、`jobWorker.ts` | 非 H.264/AAC MP4 入队转码，产物 MP4 |
| Feed 分页 | 缺失 | `videos.ts` L50–64 | 一次返回全部，`hasMore=false` |
| 播放错误重试 UI | 缺失 | `Feed.tsx` L1268–1271 | `error` 只关闭 loading，无提示/重试 |
| 数据导出/备份 API | 缺失 | — | 仅文档约定备份 `data/` 与 `uploads/` |

---

## 3. 视频播放器交互

> 说明：MyDouyin 的短视频交互实现在原生层（`ios/.../ShortFeedViewController.swift`、`FeedPlayerPool.swift`、`internal/app/app.go`），Web 客户端 `internal/webclient/static/player.js` 是长视频/剧集播放器。以下只借鉴规则。

### 3.1 上下滑动

**MikMok 现状**
- Pointer 事件实现，垂直位移超过 72px 切换，否则回弹；过渡动画 220ms；手势节流 360ms（`Feed.tsx` L549–562, L750–767, L785–938）。
- 切换在 220ms 动画结束后才真正改 `activeFeedIndex`（L754–766），新视频从动画结束才开始起播/切换 `isActive`。
- 无速度判定、无目标页提前激活；`handleWheel` 也按 18px 阈值直接触发。

**可直接借鉴的设计思想**
- 滑动判定同时看**位移比例 + 速度**：MyDouyin 以 28% 页高或 `velocity.y > 0.35` 判定翻页（`ShortFeedViewController.swift` L2660–2699）。
- **提前激活**：在减速动画期间提前 300ms 调用 `activatePage(targetPage)`，让下一视频在吸附完成前已接管播放（L2694–2698），实现“松手即播”。
- 横向手势分区：左/中区切频道、右侧区左滑进作者页（L1736–1813）。MikMok 已有“横向拖动调进度”，需明确互斥，不建议再叠加频道切换。

**可以参考的代码实现**
- `ios/MyDouyin/Features/Players/ShortFeedViewController.swift`
  - `scrollViewWillEndDragging` L2660–2699：速度/位移阈值与提前激活。
  - `activatePage` L1632–1643：切页时记录历史、重置暂停、启动播放。
  - `handleCreatorSwipePan` L1761–1813：横向阻尼与阈值（`translation.x < -72 || velocity.x < -550`）。

**需要适配 MikMok 的部分**
- 在 `handlePointerMove` 记录最近一次位移与时间，`releasePointer` 计算 `velocityY`，判定条件改为 `|offset| >= 72 || |velocity| >= 阈值`。
- 过渡开始时就切换目标卡的预热级别（把目标卡 `preload` 升为 `auto` 或直接调用 `play()` 前先 `load()`），而不是等 220ms 结束后。
- 保留 360ms 手势节流与 `stageTransition` 锁，避免快速连滑导致状态错乱。
- 横向调进度与纵向切换已通过轴锁定区分（L819–845），保持即可。

**不建议引入的部分**
- UICollectionView 分页容器、下拉刷新推荐（本地库刷新收益低）、频道横滑、嵌入 Feed、分屏/多窗口。
- 右侧边缘手势进作者页（MikMok 作者仅远程 MyTube 视频存在，交互优先级低）。

**实施成本与优先级**
- 成本：低（仅 `Feed.tsx` 手势层）。
- 优先级：**P0**（速度判定 + 提前激活，直接改善“松手即播”体感）。

---

### 3.2 双击喜爱

**MikMok 现状**
- 无双击手势。收藏只能点右侧爱心按钮（`Feed.tsx` L1350–1359），写入 `preferences.favoriteVideoIds`（`uiStore.ts` L337–344）。
- 当前“收藏”语义上更接近 MyDouyin 的“收藏/书签”，没有独立的“喜欢（liked）”。

**可直接借鉴的设计思想**
- 双击**只做喜欢，不做取消**；取消喜欢通过按钮完成，避免误触（`ShortFeedViewController.swift` L4810–4820）。
- 单击/双击消歧：单击延迟 280ms 执行；双击立即触发；350ms 内连续点击持续爆心且不触发暂停（L4797–4845）。
- 双击红心出现在**点击位置**并上浮放大淡出（`spawnHeartBurst`，L4780 附近）。
- 可配置开关：MyDouyin 设置包含 `tapToPause`、`doubleTapLike`、`doubleTapSeek`（`internal/core/backup.go` L76）。
- 乐观更新 + 失败回滚（`ShortFeedViewController.interact` L1648–1669）。

**可以参考的代码实现**
- `ShortFeedViewController.swift` L4797–4845：`handleStageTap` 的 280ms 单双击消歧与爆心窗口。
- `ShortFeedViewController.swift` L4902–4911：`didTapLike` 按钮缩放反馈。
- `internal/app/dy_local.go` L375–388：本地视频 `Liked` / `Saved` 分离存储。
- `internal/core/server.go` L933–943：`/play/interact` 写操作入口（仅借鉴接口形态）。

**需要适配 MikMok 的部分**
- 产品语义先定：建议区分 **喜欢（liked，双击）** 与 **收藏（favorite，按钮）**；若暂不区分，可先让双击切换收藏，但后续迁移成本更高。
- 存储：新增 `video_likes`（或 `video_flags`）表，主键用 canonical id（`local:<sha1>` / `mytube:<source>:<id>`），**不要写入会被重扫删除的 `videos` 行**，也不要继续膨胀 `preferences` 整数组（多标签页会互相覆盖）。
- 前端：在 `Feed.tsx` 视口点击层加双击判定（配合 3.3 单击暂停），`pointerdown` 记录坐标用于红心定位；用 CSS 动画渲染 1–3 个红心上浮；`navigator.vibrate?.(10)` 可选触感。
- 远程 MyTube 视频：只记录 MikMok 本地喜欢，不写回 MyTube。
- 需要同步处理：`Favorites.tsx` 与 Feed 信息卡展示喜欢状态；Feed 支持 `likedOnly` 过滤（`documents/legacy/system-design.md` L629 已有设计）。

**不建议引入的部分**
- 抖音账号点赞/关注/评论/分享链路、签名 WebView、评论预取。
- 原生粒子动画引擎、3D 心形特效；网页用轻量 CSS 动画足够。

**实施成本与优先级**
- 成本：低–中（前端手势 + 一张新表/接口 + 收藏页联动）。
- 优先级：**P0**。

---

### 3.3 单击暂停

**MikMok 现状**
- `handleViewportClick`（`Feed.tsx` L1413–1449）：控制栏隐藏时第一次点击只显示控制栏；控制栏可见时才在播放/暂停间切换。
- 暂停后显示暂停 HUD（文件名、时间、进度条）和播放图标（L1540–1573）；暂停时落盘进度（L1155–1182）。
- 无长按倍速；无后台自动暂停（页面切走时视频可能继续出声）。

**可直接借鉴的设计思想**
- 单击与双击共用消歧窗口：单击延迟 280ms 后切换暂停；双击取消待执行的单击（`ShortFeedViewController.swift` L4811–4844）。
- 长按临时 2 倍速，松开恢复原倍速，并显示“2.0x 倍速播放中”胶囊（L4865–4876，`PlaybackEngine.swift` L167, L193–198）。
- 直播/不可暂停场景不响应单击暂停（L4822–4830）；MikMok 可忽略直播分支。
- 桌面端点击有“待定第二次点击”逻辑（`app.go` `flipPlayback` L6536–6540），网页端不需要这么复杂。
- 应用退到后台时暂停（`PlaybackEngine.shouldPauseOnWillResignActive` L222–231）；网页端对应 `visibilitychange`。

**可以参考的代码实现**
- `ShortFeedViewController.swift` L4797–4845（单击/双击消歧）、L4865–4876（长按倍速）。
- `internal/app/app.go` L6525–6540（`toggle` / `flipPlayback`）。
- `ios/.../PlaybackEngine.swift` L193–198（`activeRate` 临时倍速覆盖）。

**需要适配 MikMok 的部分**
- 重构点击逻辑：
  - 若启用双击喜欢：单击启动 250–280ms 定时器，期间无第二次点击则切换暂停；双击取消定时器并触发喜欢。
  - 若关闭双击喜欢（设置开关）：单击立即切换暂停，不再有“先显示控制栏”的两段式；控制栏通过暂停/播放按钮或侧栏按钮控制显示。
- 长按：在 `pointerdown` 启动 350ms 定时器，期间移动超过阈值或抬起则取消；触发后设置临时倍速 `2`（保存原倍速），`pointerup/cancel` 恢复；切页/暂停/结束/失焦时强制恢复。
- 后台暂停：监听 `visibilitychange`，`hidden` 时暂停并上报进度（可选设置 `pauseOnHidden`，默认开启或与“有声播放”联动）。
- 与现有 `suppressViewportClickRef`、横向调进度、纵向切换的点击抑制逻辑配合，避免长按后误触暂停。

**不建议引入的部分**
- iOS 直播房/短剧模式的特殊点击分支；PiP、后台音频继续播放。
- 双击空格点赞（可作桌面端彩蛋，非必需）。

**实施成本与优先级**
- 成本：低（`Feed.tsx` 交互层 + 可选设置项）。
- 优先级：**P0**（与双击喜爱一起设计，避免两次改点击状态机）。

---

### 3.4 纯净模式（清屏）

**MikMok 现状**
- 播放中 5 秒后自动隐藏右侧操作区和底部导航（`Feed.tsx` L625–636，`BottomNav.tsx` L55–58）；任何点击/暂停会重新显示。
- 不是显式模式，不会隐藏信息卡/作者入口，也没有独立退出控件；重进页面状态不保留。

**可直接借鉴的设计思想**
- 独立 `isCleanScreen` 状态；隐藏顶栏、标题胶囊、渐变遮罩，只保留底部 2.5 DIP 细进度条和低透明度返回/退出按钮（`ShortFeedViewController.swift` L1045–1074）。
- 多种进入方式：眼睛按钮、双指张开/捏合手势、快捷键 `J`、分享菜单项（L1699–1719, L1935–1937）。
- 清屏状态是视图级状态，不污染视频播放；切页不自动退出，退出时给出 toast 提示（L356–374）。

**可以参考的代码实现**
- `ShortFeedViewController.swift` L356–374（`toggleCleanScreen` / `setCleanScreen`）、L1045–1074（`updateCleanScreenChrome`）、L1699–1719（`handlePinch`）。
- `guides/global-and-shortcuts.md` L91（`J` 清屏快捷键说明）。

**需要适配 MikMok 的部分**
- 在 `uiStore` 增加 `isPureMode`（可选持久化到 `preferences.pureMode`），或作为 Feed 本地状态。
- 纯净化 UI：隐藏 `.feed-screen__side-actions`、`.bottom-nav`、信息卡、作者按钮；底部显示 2–3px 进度条（复用 `currentPlaybackSeconds / activeDurationSeconds`）；保留一个淡出的“退出纯净模式”小按钮或双击/长按退出。
- 入口：侧栏增加眼睛图标按钮；设置页增加“默认纯净模式”开关；`J` 快捷键可选。
- 双指捏合手势：触屏可用 `touchstart/touchmove` 检测两指距离，桌面可忽略（低优先级）。

**不建议引入的部分**
- 隐身模式、老板键、窗口透明/置顶/托盘省电（桌面原生能力）。
- 清屏时隐藏顶部安全区渐变等原生细节。

**实施成本与优先级**
- 成本：低（样式 + 一个布尔状态）。
- 优先级：**P1**（成本低，可随 Phase 2 顺手完成）。

---

### 3.5 视频缩放

**MikMok 现状**
- 所有视频固定 `object-fit: cover`（`global.css` L710–715），横屏视频会被裁切，竖屏黑边视频无法去边。
- Feed 数据里已有 `width` / `height` / `durationSeconds`（`videos.ts` L25–48），可提前判断横竖。

**可直接借鉴的设计思想**
- 全局“画面缩放”档位并持久化：适应、铺满、拉伸、居中放大 125%/150%/175%/200%（`guides/douyin-tiktok.md` L21）。
- **按视频方向决定默认策略**：竖屏视频在竖屏视口铺满裁剪，横屏视频保持适应不裁切（`FeedPlayerPool.swift` L96–108, L346–364）。
- 缩放作为全局设置进入备份白名单（`internal/core/backup.go` L73 `shortVideoScale`）。
- 竖屏直播/视频上下自带黑边时，用居中放大裁切去除（`dy_scale.go` 场景）。

**可以参考的代码实现**
- `FeedPlayerPool.swift` L96–108（`isLandscape` 判定）、L340–364（`applyVideoGravity`）。
- `ShortFeedViewController.swift` L1917–1921（缩放菜单入口）、L1357（缩放选择器）。
- `internal/core/backup.go` L61–80（`portableSettings` 白名单）。

**需要适配 MikMok 的部分**
- CSS 映射：
  - 适应：`object-fit: contain`；
  - 铺满：`object-fit: cover`；
  - 拉伸：`object-fit: fill`；
  - 居中放大：`object-fit: cover; transform: scale(1.25/1.5/1.75/2)`，父容器 `overflow: hidden`。
- 只对 `<video>` 元素应用 `transform`，不要变换整个 `.feed-stage`（否则影响滑动手势坐标与过渡）。
- 默认策略：根据 `clip.width/height`（或 `videoWidth/videoHeight`）判断横屏；竖屏用“铺满”，横屏用“适应”。
- 设置页增加下拉选择；Feed 侧栏增加缩放菜单（可复用倍速菜单的 sheet 样式）。
- 注意：放大后 `poster` 与 video 同步缩放；暂停 HUD/进度条不受影响。

**不建议引入的部分**
- 画面旋转 90°（`R` 键，长视频场景才需要）。
- 原生 `AVPlayerLayer.videoGravity`、像素路径回退、Metal 图层。

**实施成本与优先级**
- 成本：低（CSS + 一个设置项 + 一个小菜单）。
- 优先级：**P1**。

---

### 3.6 倍速

**MikMok 现状**
- 支持 0.5/0.75/1/1.25/1.5/2（`Feed.tsx` L87），侧栏弹出选择（L1687–1726），持久化到 `preferences.playbackRate`（schema 允许 0.25–4）。
- `handlePlaybackRateChange` 同时设置 `defaultPlaybackRate` 和 `playbackRate`，并在 180ms 后校正“时间回退/被暂停”的浏览器异常（L1374–1411）。
- `FeedStageCard` 在 `playbackRate` 变化时应用倍速（L264–273），但**没有在媒体重新加载事件上重新套用**。

**可直接借鉴的设计思想**
- 新 `src` 加载会把倍速重置为 1，因此在 `loadstart / loadedmetadata / canplay / playing` 上重新套用保存的倍速（`internal/webclient/static/playback.js` L29–45）。
- 只在 `readyState >= 1` 且 `playbackRate > 0` 的 `ratechange` 上保存，避免把加载期重置值写回（L42–44）。
- 临时加速（长按 2x）与持久倍速分离；直播/图片轮播保持 1x（`PlaybackEngine.swift` L193–198）。
- 倍速上下限：常规 0.5–2.0，临时加速 0.5–4.0（L28–34）。
- `ratechange` 反向同步 UI 选中态（`player.js` L118）。

**可以参考的代码实现**
- `internal/webclient/static/playback.js` L4–45（`loadPrefs` / `savePrefs` / `keepPrefs`）。
- `internal/webclient/static/player.js` L112–120（倍速选择器与 `ratechange` 同步）。
- `ios/.../PlaybackEngine.swift` L28–34, L193–198（倍速钳制与临时加速）。

**需要适配 MikMok 的部分**
- 在 `FeedStageCard` 增加 `onLoadStart / onLoadedMetadata / onCanPlay / onPlaying` 处理：重新设置 `defaultPlaybackRate` 与 `playbackRate`（当前只有 `[playbackRate]` effect）。
- 把 `handlePlaybackRateChange` 的 180ms 校正保留，作为兜底。
- 长按 2x 使用独立 `boostRate` 状态（默认 null），`activeRate = boostRate ?? playbackRate`；`ended`、切页、暂停、组件卸载时清除。
- 倍速菜单增加当前倍速高亮（已有）；可在信息卡 pill 显示当前倍速（已有）。

**不建议引入的部分**
- 清晰度/音质/音轨切换（MikMok 后端已统一转码为单一 MP4）。
- 响度均衡、独立音轨同步（`syncAudio`）、倍速与音频时钟对齐等原生能力。
- 直播 1x 限制（MikMok 无直播）。

**实施成本与优先级**
- 成本：低。
- 优先级：**P0**（媒体加载事件重套倍速是已知浏览器坑，修复成本极低）；长按 2x 为 **P1**。

---

### 3.7 播放状态管理

**MikMok 现状**
- 状态分散在多个 `useState` 与 `useRef`：`isActiveVideoLoading`、`isActiveVideoPaused`、`isPauseHudVisible`、`currentPlaybackSeconds`、`activeClipDetails`、`playStartedForVideoIdRef`、`resumeAppliedForVideoIdRef`、`progressReportedAtSecondRef` 等（`Feed.tsx` L324–365）。
- 有 420ms 卡顿延迟才显示 loading（L1218–1250）、唤醒锁（L1068–1118）、结束模式（stop/next/repeat，L1319–1348）。
- 无显式阶段枚举；`error` 事件只隐藏 loading（L1268–1271），没有错误提示与重试。
- 异步详情请求只用 `cancelled` 标记，不可中止（L507–547）。

**可直接借鉴的设计思想**
- 显式生命周期状态机：`idle → waitingCore → resolving → buffering → playing → paused → recovering(attempt) → failed(message)`（`PlaybackEngine.swift` L79–104）。
- 用户意图与渲染状态分离：`isPlaying` 表示“用户希望播放”，`isReadyForDisplay` 表示首帧已显示，`isLoading/isBuffering` 分离。
- **代数（generation）机制**：每次打开/切换递增 `generation`，所有异步回调按代数丢弃过期结果（`PlaybackEngine.swift` L252–254；`internal/app/app.go` L4563–4569）。
- 失败自愈：自动重试若干次后进入 `failed`，UI 提供“重试/重新加载”（`player.js` L87；`PERFORMANCE.md` L22）。
- 结束只触发一次：`endedFired` / `done` 防重复连播（`playback.js` L55–69；`PlaybackEngine.swift` L257）。
- 短播放 Feed 使用更小前向缓冲、关闭等待最小缓冲策略（`PlaybackEngine.swift` L131–144, L184–189）——网页端由浏览器管理，可借鉴“优先起播”的思路。

**可以参考的代码实现**
- `ios/MyDouyin/Core/Playback/PlaybackEngine.swift` L79–104（`PlaybackPhase` / `PlaybackState`）、L131–144、L252–259。
- `internal/webclient/static/playback.js` L55–69（`onEnded` 只触发一次，含未知时长兜底）。
- `internal/webclient/static/player.js` L71–105（`AbortController` 取消旧播放请求、失败显示重试按钮）。
- `internal/app/app.go` L6418–6438（`advanceAfterFrame` 防止用户手动选择被自动连播覆盖）。

**需要适配 MikMok 的部分**
- 建议抽出 `frontend/src/hooks/useFeedPlayback.ts`（或 `Feed` 内 reducer），统一管理：
  - `phase: "idle" | "loading" | "playing" | "paused" | "buffering" | "recovering" | "failed"`；
  - `requestGenerationRef`，每次切换 `clip.id` 递增，详情响应/进度响应按代数丢弃；
  - `ended` 防重入；
  - `error` 事件进入 `failed`，显示封面 + 错误文案 + “重试”按钮（重新 `load()` 并 `play()`，必要时带 `?retry=n` 绕过坏缓存）。
- `apiRequest` 支持 `signal?: AbortSignal`（`frontend/src/api/client.ts`），切换时中止详情请求。
- 保持现有 loading 420ms 延迟、暂停 HUD、进度上报语义。
- `visibilitychange` 时暂停并上报（与 3.3 联动）。

**不建议引入的部分**
- AVPlayer 恢复/自愈、代理拦截检测、PiP、后台音频、`PlaybackMath` 的片头片尾跳过（MikMok 无片头片尾数据）。
- 原生解码器生命周期与 autorelease 管理。

**实施成本与优先级**
- 成本：中（主要在前端 `Feed.tsx` 重构状态，不改后端）。
- 优先级：**P0**（错误重试 + 代数丢弃是稳定性的基础）。

---

## 4. Feed 调度

### 4.1 当前 / 上一条 / 下一条视频管理

**MikMok 现状**
- 三卡舞台 `stageCards`（`Feed.tsx` L478–505），key 为 `clip.id`（列表 ≥3 时），React 会复用同一 DOM 节点；仅当前卡 `isActive`，邻卡 `muted` 且 `preload="metadata"`。
- 当列表只有 1–2 条时 key 退化为 `prev-<id>` / `current-<id>`，每次切换都会重建 `<video>`（L484, L492, L500）。
- 无“保留上一条已解码画面”的显式策略；离开三卡窗口的卡由 React 卸载。

**可直接借鉴的设计思想**
- 三槽位环 `[i-1, i, i+1]`，激活目标时：
  1. 先暂停其他正在播放的槽位（`pauseForPool`）；
  2. 命中已预热槽位则直接激活（不重建解码器）；否则挑选离目标最远的槽位回收（`FeedPlayerPool.swift` L117–189, L292–338）；
  3. 保留 `i-1`（非直播）用于快速滑回，预热 `i+1`；
  4. 关闭不在窗口内的一切槽位（L171–185）。
- 槽位回收按距离选择最远者（`pickSlotToRecycle` L292–309）；删除/屏蔽条目后槽位索引整体前移（`shiftAfterDrop` L276–288）。
- 所有槽位统一应用全局倍速/音量设置（`applySettings` L253–260）。

**可以参考的代码实现**
- `ios/MyDouyin/Features/Players/FeedPlayerPool.swift` 全文（核心在 L117–223, L292–338）。
- `internal/app/app.go` L4709–4762（`fill`：只打开当前视频，释放其他 slot）。

**需要适配 MikMok 的部分**
- 现有三卡结构已等价于三槽位，无需重写；改进点：
  - 修复 1–2 条列表时的 key 退化，保证 key 始终是 `clip.id`（用角色作为 key 会导致重建，可用 `data-role` 区分）；
  - 明确 prev 的预热级别：默认 `metadata`；若为本地源且当前已缓冲充足，可升级为 `auto`（见 4.2/5.4）；
  - 在卡片卸载时显式释放 `<video>`（`pause(); removeAttribute("src"); load()`），见 4.4；
  - 保持最多 3 个 `<video>` 元素；不要为了“保留播放器”在 React 外再建隐藏池（浏览器解码器由 DOM 元素持有，多建反而占内存）。
- 切换逻辑保持 `activeFeedIndex` 单向驱动，避免多个槽位同时 `autoPlay`。

**不建议引入的部分**
- 原生 `AVPlayer` 池、预解码首帧、多窗口分屏、直播房跳过、图文帖子舞台。

**实施成本与优先级**
- 成本：低。
- 优先级：**P1**。

---

### 4.2 下一条视频预加载

**MikMok 现状**
- 当前卡播放后 700ms 调用 `warmNextClip`：把 next 的 `<video>` 设为 `preload="auto"` 并 `load()`（`Feed.tsx` L718–748）。
- `warmedClipIdsRef` 只增不减；`nextClip` 的详情不预取，只在成为当前卡后才 `GET /videos/:id`（L507–547）。
- `preload` 的 poster 会随 `load()` 一并请求；`i+2` 无任何预热。

**可直接借鉴的设计思想**
- 预热分三层：
  1. **封面/头像**：预取 `i+1 … i+3`，切页时取消已过期的预取（`FeedPlayerPool.swift` L366–393）；
  2. **连接/头部**：对 `i+2` 发轻量请求预热连接，限制并发 3、TTL 5 分钟、最多 256 条（`internal/app/preload.go` L23–105, L174–178）；
  3. **下一条流**：只预取头部/轨道数据，不创建第二个解码器（`preloadNextVideo` L154–203）。
- **带宽保护**：当前视频头部尚未缓存足够时，不提前花带宽下载下一条（`internal/media/warm.go` L33–43 `CanPreload`）。
- 列表首批到达后预热前 3 条可播视频的连接（`prewarmListHead` L120–138）。
- 只在当前正在播放且未暂停/未拖动时预加载（`preloadNextVideo` L158）。

**可以参考的代码实现**
- `internal/app/preload.go` L107–203（`prewarmSlot` / `prewarmListHead` / `preloadPosters` / `preloadNextVideo`）。
- `internal/media/warm.go` L11–43（`forPreload` / `Ready` / `CanPreload`）。
- `FeedPlayerPool.swift` L192–223（预热 `i+1`）、L366–393（图片预取与取消）。

**需要适配 MikMok 的部分**
- 前端：
  - 预取 next 的详情：`apiRequest('/videos/' + next.id)`，结果放入一个小的 `detailsCache`（Map，容量 30–50，LRU）；切页时取消或丢弃过期请求。
  - 预取 `i+2` 的 poster：`new Image().src = clip.thumbnailSmUrl`，并发 ≤2，切换时保留最近 3 条、其余不主动取消（浏览器会复用缓存）。
  - 当前播放缓冲充足（`buffered.end - currentTime >= 5` 或本地源首字节快）时再把 next 升为 `preload="auto"`；远程 MyTube 或弱网降低预取级别。
- 后端：
  - 对 `i+2` 的“轻量预热”建议用 `GET /stream/:id` + `Range: bytes=0-1023`，而不是 `HEAD`：当前 `stream.ts` 只有 GET 路由且无 Range 时会 pipe 整个文件；Node 对 HEAD 虽不发送 body，但流仍会被创建读取。若要做 HEAD，需在 `stream.ts` 显式处理 `HEAD` 并直接 `end()`。
  - `detailsCache` 只缓存前端内存，不引入服务端缓存。
- 预取策略区分本地与远程：`remoteSourceId === null` 的本地视频可积极预热；远程视频仅预取详情 JSON 与缩略图，不预取流头部。

**不建议引入的部分**
- 自研 `PreloadStream` / 双路音频预读 / 签名 URL 刷新。
- 对远程 CDN 发 HEAD 预热（签名、Referer、风控差异大）。
- 24/64 MiB 服务端流缓存（见 5.4）。

**实施成本与优先级**
- 成本：低（详情缓存 + poster 预取）到中（带宽感知策略）。
- 优先级：**P0**（详情/进度预取）；带宽感知策略 **P1**。

---

### 4.3 分页提前请求

**MikMok 现状**
- `GET /api/videos/feed` 一次性合并本地全量与远程 MyTube 全量后返回，`meta.hasMore=false`（`videos.ts` L50–64）。
- 前端只加载一次（`Feed.tsx` L367–405），`feedSnapshot` 存在 Zustand 内存中。
- `documents/legacy/system-design.md` L635–653 已设计 FeedSession（mode/filters/orderedVideoIds/expiresAt），`documents/legacy/api-endpoints.md` L542–557 已规划 `mode/sessionId/cursor/limit/folderId/tag/likedOnly`。
- MyTube 目录内存缓存 TTL 30 秒（`mytubeAdapter.ts` L123, L218–230, L419–430）。

**可直接借鉴的设计思想**
- Cursor 分页 + `nextCursor/hasMore`（`internal/core/mode_douyin.go` L325–430）。
- **倒数第二条提前翻页**：`fill()` 在 `p.idx >= len(p.list)-2 || 剩余 <= ahead+2` 时调用 `more(p)`（`internal/app/app.go` L4755–4757）。
- 移动端在距末尾 5 页时请求更多，并用 `requestedMoreAtCount` 防重复（`ShortFeedViewController.swift` L1562–1567）。
- 批次处理：`fetching` 互斥、代数 `gen` 丢弃过期批次、按视频 ID 去重、`done` 标记耗尽、空批次连续过滤有上限（`app.go` L4555–4705）。
- 跨会话去重：`feed-seen.json` 记录最近 3000 个已展示 ID（`feed_seen.go` L14–59）。
- 新批次到达后预热列表头部（`prewarmListHead`）。

**可以参考的代码实现**
- `internal/app/app.go` L4555–4705（`more`：互斥、代数、去重、过滤、耗尽）。
- `internal/app/app.go` L4709–4762（`fill` 中触发下一页）。
- `ShortFeedViewController.swift` L1562–1567（`requestMoreIfNeeded`）。
- `internal/app/feed_seen.go`（已看集合持久化）。
- `internal/webclient/static/app.js` L101–113（“加载更多”按钮与 cursor 续页）。

**需要适配 MikMok 的部分**
- 后端 `GET /api/videos/feed`：
  - 新增 `limit`（默认 30/50）、`cursor`（建议 keyset：`source_mtime_ms|id` 或 offset；keyset 更稳）、返回 `meta.nextCursor`、`meta.hasMore`；
  - 无参数时保持兼容：可仍返回第一页（若现有前端一次拿全量，需要同步改造为增量加载）；
  - 合并本地 + 远程：建议本地分页 + 远程在第一页后按游标分批追加，或分别返回 `local` / `remote` 两个游标；避免每次翻页都重新拉取远程全量；
  - 增加 `mode` / `likedOnly` / `folderId` / `category` / `history` 过滤（与第 5 节联动）；
  - 本地排序可借鉴 MyDouyin `orderLocal`：播放次数少的优先 + 同次数随机（`dy_local.go` L343–355），避免每次打开都从同一批开始。
- 前端 `Feed.tsx`：
  - 维护 `clips`、`nextCursor`、`hasMore`、`isFetchingMore`、`fetchGeneration`；
  - 当前索引 `>= clips.length - 3` 或剩余不足 3 条时自动请求下一页；
  - 请求中不重复触发；新批次按 ID 去重后 append；切换筛选时重置并丢弃旧批次（代数）。
- 注意：`feedSnapshot` 作为初始占位（避免闪屏）可保留，但需要记录对应筛选条件与过期时间。

**不建议引入的部分**
- 抖音推荐流的过滤规则、跳过直播/广告、验证码处理、多批次空过滤策略（本地库没有广告/直播）。
- 每页重新拉取 MyTube 全量目录（应复用 30s 缓存，并在远程源配置变化时失效）。

**实施成本与优先级**
- 成本：中（后端分页 + 前端增量加载 + 与过滤条件协同）。
- 优先级：**P1**（本地视频量大或远程源视频多时价值明显；若首版库很小可稍后）。

---

### 4.4 快速切换时的资源释放与播放器生命周期

**MikMok 现状**
- `stageTransition` 期间拒绝新手势（L552–554），叠加 360ms 节流，快速滑动被限制为串行。
- 切换索引后旧卡从舞台移除，React 卸载 `<video>`；但无显式 `unload` 清理。
- 详情请求只设 `cancelled` 标志，请求仍在进行（L513–547）；进度请求无重试，失败静默（`.catch(() => undefined)`）。
- 页面隐藏/卸载时通过 `pagehide` + `sendBeacon` 保存进度（L691–716, L1048–1066）。
- 定时器在卸载时统一清理（L984–994）。

**可直接借鉴的设计思想**
- 显式卸载：`pause() + removeAttribute('src') + load()`，让浏览器立即释放解码缓冲（`internal/webclient/static/media.js` L103–107）。
- 代数丢弃：旧请求结果按代数丢弃，不污染新状态（`PlaybackEngine.swift` L252；`app.go` L4563）。
- 释放前保存进度：切换/关闭/卸载时先落盘（`PERFORMANCE.md` L10–12；`player.js` L212–215 `abort` 时 flush）。
- 最多保留当前 + 一个返回用暂停播放器（`app.go` `hold` L4766–4777；`PERFORMANCE.md` L12）——网页端三卡中的 prev 已承担此角色。
- 进度上报时机：定时 10s/5s + 暂停 + 拖动结束 + 页面隐藏 + 退出 flush，`keepalive`（`player.js` L182–216）。

**可以参考的代码实现**
- `internal/webclient/static/media.js` L103–107（`unload`）。
- `internal/webclient/static/player.js` L182–216（`trackProgress`：定时、pause、visibilitychange、abort flush）。
- `internal/app/app.go` L4743–4747（`fill` 中释放非当前 slot）、L4766–4777（`hold`）。
- `PERFORMANCE.md` L5–24、L136–144（解码器数量与释放原则）。

**需要适配 MikMok 的部分**
- `FeedStageCard` 增加卸载清理 effect：`return () => { video.pause(); video.removeAttribute("src"); video.load(); }`，仅在卡片真正卸载时执行（key 复用则不会触发）。
- 增加进度去重：暂停触发 `handleActiveVideoPause` 与卸载清理可能重复 POST；用一个 `lastReportedPosition` 或时间戳节流（例如 1 秒内同位置只报一次）。
- `loadDetails` 使用 `AbortController`，在 `activeClip.id` 变化/卸载时 `abort()`；`apiRequest` 透传 `signal`。
- 进度上报失败队列：内存中保存 `{videoId, positionSeconds, completed, updatedAt}` 最新值，监听 `online` 或下一次播放/暂停时补发（借鉴 MyDouyin 延迟重试思路，不必落盘）。
- 切换速度：可在过渡动画开始时就切换 `activeFeedIndex`（见 3.1），同时保持 360ms 节流防止误滑；`stageTransition` 期间仍应忽略新手势，避免三卡错位。
- 页面隐藏（`visibilitychange` hidden）时也触发一次进度上报（补充现有 `pagehide`）。

**不建议引入的部分**
- 原生解码器释放、autorelease pool、`debug.SetGCPercent`、流关闭顺序等原生内存治理。
- 保留多个隐藏播放器以“秒开返回”（网页端三卡已覆盖相邻返回）。

**实施成本与优先级**
- 成本：低–中。
- 优先级：**P0**。

---

### 4.5 播放会话与进度上报（补充）

**MikMok 现状**
- `POST /videos/:id/play` 记录一次播放开始（`videos.ts` L201–232）；`playbackStateService.markPlay` 立即 `play_count + 1`，并保留原续播位置（新位置 >0.5s 才覆盖）（`playbackState.ts` L82–94）。
- `POST /videos/:id/progress` 更新续播位置；`completed=true` 时归零（L96–107）；`last_played_at` 只在 `markPlay` 时更新。
- 前端在首次 `play` 事件上报 `/play`（L1120–1153），每 5 秒、暂停、卸载、`pagehide` 上报 `/progress`。
- 无“观看满 X 秒才算看过”阈值；`playCount` 在起播瞬间即计数（加载失败也会计数）。

**可直接借鉴的设计思想**
- 观看阈值：播放满 2 秒才算“看过”，才进入历史（`internal/app/watched.go` L22–28）。
- 结束判定留余量：距离结尾 3 秒视为看完（`internal/hub/hub.go` L152–159）；恢复位置小于 3 秒不恢复、接近结尾不恢复（L167–178）。
- 进度上报携带 `durationSec`、`finished`、`flush`；退出/隐藏时 `flush=true` 并 `keepalive`（`player.js` L182–216）。
- 待上报队列在退出时落盘、下次启动恢复（`watched.go` L65–113）；MikMok 单服务端可简化为内存重试。
- 播放会话（`sessionId`）用于释放服务端资源（`player.js` L90–91）；MikMok 的 `/stream/:id` 无会话、无状态，不需要。

**可以参考的代码实现**
- `internal/app/watched.go` L22–52, L65–113。
- `internal/hub/hub.go` L152–178（`Finished` / `Unfinished` / `ResumeAt`）。
- `internal/webclient/static/player.js` L182–216。

**需要适配 MikMok 的部分**
- `playbackStateService`：
  - `reportProgress` 同步更新 `last_played_at = now`（历史排序需要）；
  - 增加“观看阈值”逻辑：`/play` 仍可计数，但历史列表只展示 `last_played_at` 且 `resume_position > 0` 或 `completed` 的记录；或者仅在进度 ≥2s 时更新 `last_played_at`；
  - `completed=true` 时保留 `last_played_at`（历史仍可见），`resume_position_seconds=0`（已实现）；
  - `schema` 可增加 `duration_seconds` / `finished` 字段（或复用 `completed` 语义）。
- 前端：`/play` 改在 `playing` 且 `currentTime >= 2` 时发送一次，或保留首次 `play` 但由后端忽略过短播放；建议与历史列表口径一致。
- `completed` 判定：现有 `handleActiveVideoEnded` 上报 `completed=true`（L1319–1334），保持。

**不建议引入的部分**
- 服务端 PlaySession 生命周期与签名 URL。
- 第三方平台观看上报批处理（Douyin `watched.json`、红果/番茄云同步）。

**实施成本与优先级**
- 成本：低。
- 优先级：**P0**（与 5.4 观看历史一起改）。

---

## 5. 分类与内容组织

### 5.1 本地视频分类

**MikMok 现状**
- 无分类/标签功能。`documents/legacy/system-design.md` L384–404 设计了 `tags` / `video_tags` 表，但未实现。
- 重要约束：`videoIndexService.replaceFolderVideos` 每次扫描会先 `DELETE FROM videos WHERE folder_id = ?` 再整批插入（`videoIndex.ts` L171–203）。因此**任何挂在 `videos` 行上的用户数据（liked、tags、分类）都会在重扫时丢失**；若使用 `ON DELETE CASCADE` 的外键子表也会被级联清空。
- 视频主键为 `sha1(sourcePath)`（`videoIndex.ts` L112–114），重扫后同一文件 ID 稳定；canonical ID 为 `local:<id>` / `mytube:<source>:<id>`（`videoIds.ts` L14–20）。

**可直接借鉴的设计思想**
- 数据模型：`localStore { Folders[], Categories[]（有序）, Videos: map[path] { Plays, Liked, Saved, Categories[] } }`，用户状态与扫描结果分离（`internal/app/dy_local.go` L115–131）。
- 分类规则：去空格、非空、不重名；支持多分类；分类顺序即展示顺序；重命名/删除同步更新所有视频（L394–471）。
- 单个视频的“分类菜单”常驻：勾选多个分类、输入新分类回车即创建并归入、数字键 1–9 快捷勾选、管理入口（L885–941）。
- 分类管理对话框：列表显示每类视频数，支持改名、删除、新建（L973–1030）。
- 排序：播放次数少的优先，同次数随机打散（`orderLocal` L343–355）。
- 本地视频封面：优先同名 sidecar 图片，否则抽帧；封面键包含文件大小与修改时间（`localCoverKey` L717–719）。

**可以参考的代码实现**
- `internal/app/dy_local.go` L115–161（`localStat` / `localStore` / `localFilter`）。
- `dy_local.go` L394–471（分类增删改与归类）。
- `dy_local.go` L885–941（分类菜单 UI 逻辑）、L973–1030（分类管理对话框）。
- `dy_local.go` L343–355（排序）。

**需要适配 MikMok 的部分**
- 数据库（SQLite）：
  - `categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, normalized_name TEXT UNIQUE, sort_order INTEGER, created_at INTEGER)`；
  - `video_categories (video_id TEXT NOT NULL, category_id TEXT NOT NULL, created_at INTEGER, PRIMARY KEY(video_id, category_id))`；
  - **不要对 `videos` 建外键级联**，或者先把扫描改成 upsert + 软删除（`hidden=1`）。推荐同时做“重扫改为 upsert/标记缺失”，这也能解决未来收藏/喜欢/历史的健壮性。
- 后端服务与路由：
  - `GET /api/categories`（含引用计数）、`POST /api/categories`、`PATCH /api/categories/:id`（改名/排序）、`DELETE /api/categories/:id`；
  - `PATCH /api/videos/:id` 支持 `categoryIds`（或 `categories` 名称数组），与 `liked`、`favorite` 一并更新（对应 `documents/legacy/api-endpoints.md` L420–447 规划）；
  - Feed/文件夹/收藏列表返回每个视频的 `categories` 数组。
- 前端：
  - Feed 信息卡显示分类 pills（类似现有 `folderName`/`mimeType` pills，L1749–1763）；
  - 侧栏“分类”按钮弹出选择面板（勾选/新建）；
  - 设置或文件夹页增加“管理分类”；
  - Feed 顶部筛选 chips（全部/喜欢/收藏/历史/各分类）。
- 远程 MyTube 视频：可允许本地打分类（按 canonical id 存储），不写回 MyTube；或首版仅本地视频支持，远程仅展示合集。
- 注意：分类名与现有“文件夹名”区分，界面文案避免混淆（“分类” vs “来源/文件夹”）。

**不建议引入的部分**
- 系统回收站/删除源文件（NAS 挂载多为只读，误删风险高）。
- 同名 sidecar 弹幕/字幕/封面解析、本地 HTTP 文件服务（MikMok 已有 `/stream` 与缩略图服务）。
- 以文件路径作为用户数据主键（用稳定 video id 更安全，可兼容远程）。

**实施成本与优先级**
- 成本：中（新表 + CRUD + Feed 筛选 + UI）。
- 优先级：**P1**（Phase 2 内容组织）。

---

### 5.2 分类入口与浏览

**MikMok 现状**
- 底部导航固定 4 项：推荐 / 收藏 / 文件夹 / 设置（`BottomNav.tsx` L46–51）。
- 文件夹页展示挂载源与上传面板；文件夹视频页可播放单条并跳转 `/feed?video=<id>`（`FolderVideos.tsx` L114–124），但进入 Feed 后只在全量列表中定位，不保留来源上下文。
- 收藏页是独立列表，无分页/搜索。

**可直接借鉴的设计思想**
- 本地页头部：`全部 / 喜欢 / 收藏` 三个 shelf + 分类标签 + “管理分类” + “开始刷播” + “添加/管理文件夹”（`dy_local.go` L599–637）。
- 从筛选列表“开始刷播”：点击任一卡片从该位置进入沉浸式播放，并在同一筛选集合内继续上下滑（`playLocalOrExternal`，L804–806）。
- 卡片展示：封面、播放次数、喜欢/收藏标记、分类、文件夹名（L768–808）。
- 全局历史面板：`观看记录 / 本地收藏` 两个 tab，可按来源/类型筛选、搜索、删除（`local_bookmarks_1195.go` L80–292）。

**可以参考的代码实现**
- `internal/app/dy_local.go` L599–637（`localHeader`）、L660–808（`localGrid` / `localCard`）。
- `internal/app/local_bookmarks_1195.go` L80–117（历史/收藏切换）、L132–292（收藏面板筛选）。
- `internal/webclient/static/app.js` L264–289（历史页：分页、单条删除、清空）。

**需要适配 MikMok 的部分**
- 路由与上下文：
  - 让 `/feed?video=<id>` 支持附加 `filter` 参数（`liked` / `favorite` / `history` / `folder:<id>` / `category:<id>`），Feed 按筛选条件拉取列表并在该集合内滑动；
  - 收藏页/文件夹视频页/历史页的“播放”按钮都带上对应 filter。
- 底部导航：
  - 方案 A（低改动）：保留 4 项，把“收藏”页改为三 tab（喜欢/收藏/历史），分类作为筛选 chips 放在推荐页顶部；
  - 方案 B：底部改为 推荐/喜欢/收藏/历史/文件夹/设置 会超过移动端 5 项上限，不推荐；可将“文件夹”与“分类”合并为“资料库”页，或把“设置”移到顶栏。
  - 建议方案 A，并在 Feed 顶部增加筛选 chips（纯净模式下隐藏）。
- 分类管理入口：放在“文件夹/资料库”页或设置页，避免底部导航膨胀。

**不建议引入的部分**
- 10 模式侧栏、可自定义侧栏、引力场首页/搜索/关注/私信/通知。
- 多窗口、分屏、桌面快捷键大全（可保留少量键盘快捷键：↑↓/空格/J）。

**实施成本与优先级**
- 成本：中。
- 优先级：**P1**。

---

### 5.3 喜爱列表 / 收藏列表

**MikMok 现状**
- 只有一套 `favoriteIds`，存于 `preferences.favoriteVideoIds`（`preferencesService.ts` L16–22），通过 `PATCH /api/preferences` 整数组覆盖（`uiStore.ts` L337–344）。
- `Favorites.tsx` 先拉取 `/videos/feed` 全量，再在客户端按 `favoriteIds` 过滤（L31–65）；不在当前 Feed（隐藏、不可播、远程源被移除）的视频无法展示。
- 没有“喜欢”概念，没有收藏夹/分组，没有收藏时间。
- 收藏页显示封面、标题、来源、大小、时长、播放状态、移除、播放（L100–137）。

**可直接借鉴的设计思想**
- 喜欢（liked）与收藏（saved）分离；本地收藏独立于账号与历史，不会被历史覆盖（`local_bookmarks_1195.go` L42–53）。
- 收藏条目带 `SavedAt` 时间，列表按收藏时间倒序（`hub/log.go` L143, L584–588）。
- 收藏夹（Folder）：创建/重命名/删除，一个条目可属于多个收藏夹，`SetBookmarkFolders` 全量替换归属（`hub/folders.go` L15–143）。
- 列表内搜索、按来源/类型筛选、显示数量（`local_bookmarks_1195.go` L132–292）。
- 卡片展示观看进度条与观看日期（`webclient/static/app.js` L67–94）。
- 写操作乐观更新 + 失败回滚（`ShortFeedViewController.interact` L1648–1669）。

**可以参考的代码实现**
- `internal/hub/hub.go` L127–147（`Item` 含 `SavedAt`）。
- `internal/hub/folders.go` 全文。
- `internal/app/local_bookmarks_1195.go` L132–292。
- `internal/webclient/static/app.js` L67–94（卡片进度条）。

**需要适配 MikMok 的部分**
- 数据表（推荐）：
  - `video_favorites (video_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL)`；
  - `video_likes (video_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL)`；
  - 若要做收藏夹：`favorite_folders (id, name, sort_order, created_at)` + `favorite_folder_items (folder_id, video_id)`。
  - 同样不依赖 `videos` 外键级联，使用 canonical id。
- 迁移：启动时把 `preferences.favoriteVideoIds` 一次性导入 `video_favorites`，之后移除该键（保留读取兼容一个版本）。
- API：
  - `GET /api/videos/:id` 返回 `liked` / `favorited`；
  - `POST/DELETE /api/videos/:id/like`、`POST/DELETE /api/videos/:id/favorite`（或统一 `PATCH /api/videos/:id`）；
  - `GET /api/videos?filter=liked|favorite&cursor=&limit=`（或 `/api/library/...`），返回视频详情 + 收藏时间 + 观看进度，不依赖当前 Feed 全量。
- 前端：
  - `Favorites.tsx` 改为调列表 API，不再拉全量 Feed 过滤；
  - Feed 按钮：爱心=喜欢（双击也可触发），星标/书签=收藏；信息卡显示两态；
  - 空状态与失败提示保持现有风格。
- 远程视频：收藏/喜欢只存 MikMok 本地，按 canonical id 稳定保存；远程源被禁用/删除时，列表仍可展示标题/封面缓存或标记“来源不可用”。

**不建议引入的部分**
- 抖音账号收藏/关注、收藏夹同步到云端账号、分享面板。
- 收藏夹首版可不做（Phase 3 可选），先做喜欢/收藏两态 + 独立列表。

**实施成本与优先级**
- 成本：中（表 + 迁移 + 接口 + 页面改造）。
- 优先级：**P0**（个人内容闭环的核心）。

---

### 5.4 观看历史

**MikMok 现状**
- `playback_state` 已记录 `play_count`、`resume_position_seconds`、`last_played_at`（`db/index.ts` L80–86），但：
  - 没有历史列表 API；
  - 没有历史页面/入口；
  - `last_played_at` 只在 `/play` 时更新；
  - 没有单条删除/清空；
  - 恢复上次视频依赖 `preferences.lastActiveVideoId`（`Feed.tsx` L452–468）。
- 文件夹视频列表已展示 `playCount` 与 `resumePositionSeconds`（`folders.ts` L114–131）。

**可直接借鉴的设计思想**
- 统一时间线：一条记录包含标题、作者、封面、时长、进度、观看时间；按观看时间倒序（`hub/log.go` L244–262）。
- 合并规则：同一视频再次观看更新进度与时间；已看完（距结尾 3 秒）标记完成；恢复位置小于 3 秒不续播（`hub/hub.go` L152–178）。
- 删除单条：记录“隐藏时间”墓碑，避免旧副本回流（`hub/log.go` L425–441）——单服务端不需要墓碑，直接删/清空即可。
- 清空全部：二次确认（`app.js` L264–289）。
- 隐私：无痕模式暂停记录（`hub/log.go` L224–242）——Phase 3 可选。
- 卡片显示进度条与观看日期（`app.js` L67–94）。

**可以参考的代码实现**
- `internal/hub/log.go` L244–262（`Recent`）、L389–441（`Clear` / `Forget`）。
- `internal/webclient/static/app.js` L264–289（历史页加载更多、删除、清空）。
- `ios/MyDouyin/Core/AppStore.swift` L1532–1551（`recordHistory` / `removeHistory`）。

**需要适配 MikMok 的部分**
- 后端：
  - `GET /api/history?limit=50&cursor=`：`playback_state JOIN videos ON videos.id = legacy local id` 取标题/缩略图/时长/文件夹，按 `last_played_at DESC`；远程 MyTube 视频无法 JOIN 本地 `videos`，需通过 adapter 取详情或把快照字段存入历史表；
  - 更稳妥的做法：新增 `watch_history (video_id TEXT PRIMARY KEY, title, author, cover_url, duration_seconds, folder_name, resume_position_seconds, play_count, last_played_at, completed INTEGER)`，每次上报进度时 upsert 快照，历史列表直接读该表，不依赖远程源可用性；
  - `DELETE /api/history/:id`、`DELETE /api/history`；
  - 进度上报更新 `last_played_at`。
- 前端：
  - 历史页（可作为收藏页的一个 tab 或独立路由 `/history`）；
  - 卡片显示封面、标题、来源、进度条、观看时间、“继续播放”（带 `?video=` 与 `filter=history`）、“移除”；
  - 顶部“清空历史”二次确认；
  - 底部导航/收藏页 tab 入口。
- 与恢复播放联动：`lastActiveVideoId` 可继续保留在 preferences（跨设备恢复上次视频），历史记录负责列表展示；两者口径统一为“观看满 2 秒才记录”。

**不建议引入的部分**
- 多平台历史合并、站点历史拉取、墓碑与清除时间映射（单服务端无“外部副本回流”问题）。
- 剧集/集数/季/书签进度模型。

**实施成本与优先级**
- 成本：低–中（一张快照表 + 两个删除接口 + 页面）。
- 优先级：**P0**。

---

## 6. 缓存与性能

### 6.1 视频数据缓存

**MikMok 现状**
- 本地库以 SQLite 为唯一数据源，`/api/videos/feed` 每次直接查询（本地查询很快，但全量返回随库增长）。
- 远程 MyTube 目录内存缓存 30 秒（`mytubeAdapter.ts` L123, L419–430），远程源变更时清空（L222, L226）。
- 前端 `feedSnapshot` 仅存在于内存，刷新页面后需重新请求；首屏 loading 用空状态文案（`Feed.tsx` L1470–1483）。

**可直接借鉴的设计思想**
- Stale-while-revalidate：先用上次快照立即渲染，同时后台刷新（`fastcache.go` L68–124 `loadOrbitCache` / `saveOrbitCache`）。
- 快照带 `SavedAt` 与 TTL（24 小时），限制条目数；原子写入（临时文件 + rename）（`fastcache.go` L173–188）。
- 小型缓存必须有上限与淘汰（`preload.go` 的 TTL/条数上限、`hub` 的 2000 条上限）。
- 失效时机明确：配置/源变化时清缓存。

**可以参考的代码实现**
- `internal/app/fastcache.go` L19–25（常量）、L68–124（快照读写）、L173–188（`writeJSONAtomic`）。
- `internal/app/mytubeAdapter.ts`（MikMok 自身已有 30s 缓存，可保持）。

**需要适配 MikMok 的部分**
- 前端：把最近一次成功加载的 feed 第一页写入 `sessionStorage` 或 `localStorage`（带 `savedAt`、筛选条件、TTL 如 10 分钟），下次进入先渲染缓存再刷新；注意控制大小（例如最多 50 条、只存列表字段）。
- 后端：本地数据不需要 JSON 文件缓存；可为 `/api/videos/feed` 增加 `ETag`/`Last-Modified` 或 `Cache-Control: private, max-age=5`（配合前端条件请求），收益有限，优先级低。
- 远程目录缓存：保持 30s；若发现弱网卡顿可提高到 60–120s，并在“测试连接/发现/保存来源”时主动失效。

**不建议引入的部分**
- 用 JSON 文件替代 SQLite 存业务数据、按模式划分的多份缓存文件、orbit 环形推荐缓存。

**实施成本与优先级**
- 成本：低。
- 优先级：**P1**。

---

### 6.2 封面缓存

**MikMok 现状**
- 扫描时生成 `thumbnails/<id>.jpg` 与 `thumbnails-sm/<id>.jpg`（`thumbnailService.ts`）；通过 `response.sendFile` 返回（`videos.ts` L127–199），Express 默认带 `ETag`/`Last-Modified`，但 `Cache-Control` 为 `public, max-age=0`（每次需回源校验）。
- Feed 通过 `<video poster={thumbnailSmUrl}>` 与 loading overlay 背景图使用缩略图；列表页 `<img loading="lazy">`。
- 远程缩略图经 `pipeUpstreamResponse` 透传（`videos.ts` L130–140），缓存头取决于上游。

**可直接借鉴的设计思想**
- 封面磁盘缓存：按 `maxEdge|url` 的 SHA-256 命名，最多 96 个文件，每写 24 次裁剪一次，临时文件 + rename 原子写入，队列满时跳过（可选缓存）（`fastcache.go` L190–283）。
- 内存图片缓存有**像素预算**：最多 96 张 / 56 MiB；限制并发下载 12、并发解码 4、软通道 2；失败地址保留避免每帧重试；首次到达才淡入（`images.go` L104–131, L136–160）。
- 移动端：内存 64 MiB（按字节计费）、磁盘 200 MiB、同 URL 去重、预取与取消、下采样到 1600px（`ImagePipeline.swift` L13–143）。
- 服务端图片代理长缓存：`Cache-Control: private, max-age=86400`，并限制可访问主机（`internal/core/image.go` L244, L395）。
- 预取下一批封面（`FeedPlayerPool.prefetchUpcomingArtwork` L366–393）。

**可以参考的代码实现**
- `internal/app/fastcache.go` L190–283。
- `internal/app/images.go` L104–160。
- `ios/MyDouyin/Core/ImagePipeline.swift` L13–143。
- `internal/core/image.go` L395。

**需要适配 MikMok 的部分**
- 后端：
  - 本地缩略图响应加长缓存：`Cache-Control: private, max-age=86400, immutable`；由于缩略图内容可能在重扫后变化，URL 追加版本参数 `?v=<sourceMtimeMs>` 或在重扫时清理/重生成缩略图（当前按 videoId 命名，重扫同 ID 会覆盖文件，浏览器可能拿旧缓存）。最稳妥：前端使用 `thumbnailSmUrl + "?v=" + clip.updatedAt`。
  - 远程缩略图：代理时补充/覆盖 `Cache-Control: private, max-age=3600`（确认上游是否已有）；注意 `pipeUpstreamResponse` 当前实现（`utils/proxy.ts`）需检查是否会透传 `Set-Cookie` 等头，只保留必要头。
- 前端：
  - 预取下一条/下两条缩略图（`new Image()`，并发 ≤2），切页时丢弃过期引用；
  - 列表页保持 `loading="lazy"`；
  - 不在 DOM 中同时保留大量全尺寸缩略图（Feed 只有三卡）。
- 浏览器本身已承担内存/磁盘图片缓存，不需要在前端再实现 LRU 图片库。

**不建议引入的部分**
- 在 Node 端实现自研图片内存/磁盘缓存与解码管线（浏览器已做；服务端只需正确的缓存头）。
- HEIC 转码、GPU 纹理释放、像素预算管理。
- 96 个文件的封面磁盘缓存上限（交给浏览器 HTTP 缓存策略）。

**实施成本与优先级**
- 成本：低。
- 优先级：**P0**（缓存头 + 版本参数 + 预取下一张，收益直接）。

---

### 6.3 元数据预加载

**MikMok 现状**
- Feed 列表字段已较完整：`id/title/folderId/folderName/streamUrl/mimeType/sourceSize/playbackStatus/durationSeconds/width/height/thumbnailSmUrl/updatedAt/author/collections`（`videos.ts` L25–48）。
- **不包含** `resumePositionSeconds`、`playCount`、`liked/favorited`、分类；这些只在 `GET /videos/:id` 返回（L66–125）。
- 当前卡切换后才请求详情（`Feed.tsx` L507–547）；若详情慢于视频 `loadedmetadata`，续播位置要等详情到达后才应用（L1017–1025），可能出现“从 0 播一下再跳转”的观感。
- 远程 MyTube 视频详情需要走 adapter 请求上游，延迟更明显。

**可直接借鉴的设计思想**
- 播放会话返回时即携带 `resumePositionSec`、`durationSec`、`actions` 等，播放器无需二次请求即可续播（`internal/core/model.go` L354–406）。
- 卡片数据自带 `progressSec`，列表即可显示进度（`webclient/static/app.js` L67–84）。
- 预热下一条的流/会话与封面（`FeedPlayerPool.warmNextIfNeeded` L192–223）。
- 注释/详情等次级数据延后预取（`app.go` L3426–3430 `prefetchComments`），不阻塞首屏。

**可以参考的代码实现**
- `internal/core/model.go` L354–406（`PlaySession`）。
- `internal/core/server.go` L842–895（进度写入与合并）。
- `internal/app/app.go` L154–203（`preloadNextVideo`）。
- `FeedPlayerPool.swift` L192–223。

**需要适配 MikMok 的部分**
- 后端：
  - `/api/videos/feed` 批量附带 `resumePositionSeconds`、`lastPlayedAt`、`playCount`、`liked`、`favorited`、`categories`（一次查询 `playback_state` + 新表，避免 N+1）；
  - 远程视频同样从本地 `playback_state` 取进度（已按 canonical id 存储，`videos.ts` L76–83 已验证可行）；
  - 远程视频的 `liked/favorited/categories` 来自本地新表。
- 前端：
  - 进入 Feed 后预取当前卡与下一卡的详情（用于信息卡与续播兜底），缓存到 `detailsCache`；
  - `activeClip` 的续播位置优先取 `activeClipDetails.resumePositionSeconds ?? clip.resumePositionSeconds ?? session`，避免等待详情；
  - 信息卡先用 feed 字段渲染，详情到达后补充编码/文件夹路径/播放次数。
- 保持 `/videos/:id` 作为详情与兜底，不删除。

**不建议引入的部分**
- 评论/弹幕/章节/选集/清晰度等元数据预取。
- 对远程 CDN 的会话预热与签名刷新。

**实施成本与优先级**
- 成本：低。
- 优先级：**P0**。

---

### 6.4 弱网络与 NAS 延迟处理

**MikMok 现状**
- 卡顿 420ms 后才显示 loading overlay（带封面背景），`waiting/stalled` 均触发（`Feed.tsx` L1218–1266）。
- 流接口支持 Range、ETag、`Cache-Control: private, max-age=120`（`stream.ts` L83–114）。
- 视频 `error` 无提示、无重试（L1268–1271）。
- 拖动进度时有 HUD 显示时间/进度条（L1518–1539），无拖动后的缓冲提示。
- 远程 MyTube 流通过代理透传（`stream.ts` L50–59），弱网时无重试/缓存。
- 扫描/转码已后台化并有限并发，NAS 首次冷启动时可能等待磁盘唤醒。

**可直接借鉴的设计思想**
- 拖动后 300ms 仍未落位才显示居中缓冲提示（`app.go` L6440–6477）。
- 慢网络时**不抢跑**下一条预加载：当前头部缓存不足时暂停预加载（`media/warm.go` L33–43）。
- 代理分块 LRU 缓存：256 KiB 分块、单路由 24 MiB、全局 64 MiB，回拖/重看免回源（`media/proxy_cache.go` L13–19）。
- 首帧流式起播而非整段下载（`PERFORMANCE.md` L30–36）。
- 失败可见且可重试（`PERFORMANCE.md` L22）。
- 有限并发：扫描处理有限并发、转码 2 路并发（`webclient/transcode.go` L32–39）、预热连接 3 并发（`preload.go` L24）。

**可以参考的代码实现**
- `internal/media/proxy_cache.go` L13–130（分块 LRU 与释放）。
- `internal/media/warm.go` L33–43（`CanPreload`）。
- `internal/app/app.go` L6440–6477（`seekBufferDelay`）。
- `internal/webclient/transcode.go` L32–39（并发槽位）。
- `PERFORMANCE.md` L5–36。

**需要适配 MikMok 的部分**
- 前端（优先）：
  - `error` 状态展示封面 + 错误文案 + “重试”按钮（重新 `load()` / 重新拉详情）；
  - 拖动 `seeked` 后若 300–400ms 未恢复播放，显示缓冲提示（复用 loading overlay）；
  - 根据当前缓冲（`buffered`）与网络类型决定预加载级别：本地源默认预热；`navigator.connection?.saveData` 或 `effectiveType` 为 `2g/3g` 时降低预取；
  - 进度上报失败进入内存队列重试（见 4.4）。
- 后端（按需，Phase 3）：
  - 对远程 MyTube 流增加带预算的分块缓存或至少增加超时/重试/连接复用（Node `http.Agent` keepAlive）；本地文件不做内存缓存；
  - 为 `/stream/:id` 增加 `HEAD` 支持与首字节快速失败；
  - 扫描/缩略图生成保持有限并发（现有实现已有，确认 NAS 上并发数不过高）；
  - 对远程缩略图增加超时与失败兜底（返回占位而非长时间挂起）。

**不建议引入的部分**
- 在本地 NAS 场景引入 24/64 MiB 代理内存缓存（小内存设备不划算，Express 直读磁盘已足够快）。
- HEVC 解码探测与 Web 端 ffmpeg 实时转码兜底（MikMok 已在扫描阶段判定并转码为 H.264/AAC MP4，`playbackPolicy.ts` L18–25）。
- HLS/hls.js（MikMok 输出单一 MP4，不需要 584 KB 的 hls.js）。

**实施成本与优先级**
- 成本：前端低；后端远程流增强中。
- 优先级：错误重试/缓冲提示 **P0**；远程流缓存/重试 **P2（Phase 3）**。

---

### 6.5 内存与资源预算

**MikMok 现状**
- 舞台最多 3 个 `<video>`；`feedSnapshot` 持全量列表；无显式缓存上限（详情、预取）。
- 后端 SQLite 预编译语句；缩略图/转码落盘；job worker 串行/有限并发。

**可直接借鉴的设计思想**
- 所有缓存都要有**数量/字节上限 + 淘汰策略 + 并发上限**：
  - 图片内存 96 张 / 56 MiB，下载 12 并发、解码 4 并发（`images.go` L104–131）；
  - 预取集合 256 条 / 5 分钟 TTL（`preload.go` L23–28）；
  - 历史 2000 条（`hub/log.go` L17）；
  - 已看 3000 条（`feed_seen.go` L14）；
  - 封面磁盘 96 文件（`fastcache.go` L19–25）。
- 解码器数量最小化：当前 + 最多一个返回用播放器（`PERFORMANCE.md` L12, L48）。
- 文档化实测预算（`PERFORMANCE.md`）。

**可以参考的代码实现**
- `internal/app/images.go` L104–131。
- `internal/app/preload.go` L23–28。
- `PERFORMANCE.md` L5–24, L136–144。

**需要适配 MikMok 的部分**
- 前端：
  - `detailsCache` 限制 30–50 条 LRU；
  - 图片/封面预取并发 ≤2；
  - 进度重试队列只保留每个视频最新一条，总条数上限（如 50）；
  - 保持三卡渲染，禁止为“预加载”额外挂载隐藏 `<video>`。
- 后端：
  - 如果 Phase 3 增加远程流缓存/远程详情缓存，明确字节上限与释放时机；
  - 转码/扫描并发继续受控。

**不建议引入的部分**
- 手动 GC 参数、原生 autorelease、像素缓冲复用等原生内存技巧。

**实施成本与优先级**
- 成本：低。
- 优先级：**P1**。

---

## 7. 跨设备能力

### 7.1 播放历史持久化与观看位置恢复

**MikMok 现状**
- 服务端 SQLite 持久化：`playback_state`（`video_id` canonical、`play_count`、`resume_position_seconds`、`last_played_at`、`updated_at`）——**跨设备天然共享**，只要访问同一个 MikMok 实例。
- `preferences.lastActiveVideoId` 记录上次观看视频，进入 Feed 时自动定位（`Feed.tsx` L452–468）。
- 续播位置在 `loadedmetadata` 应用，取 `max(服务端续播, 本次会话续播)`，距结尾 1 秒内不续播（L1184–1206）。
- 进度每 5 秒、暂停、卸载、`pagehide` 上报（L1273–1317, L1048–1066）。
- 缺口：无历史列表/删除；`last_played_at` 不随进度更新；无观看阈值；`/play` 计数过早；离线/弱网失败静默丢弃；登录会话未持久化（与历史无关但影响多设备访问安全）。

**可直接借鉴的设计思想**
- 观看满 2 秒才算看过并写入时间线（`watched.go` L22–28）。
- 完成判定留 3 秒余量；续播至少 3 秒；看完后不再续播（`hub.go` L152–178）。
- 合并规则：
  - 同一条目再次观看，用本次的集数/进度覆盖；本次没有进度时保留旧进度（`hub/log.go` L184–211）；
  - 跨来源合并时同集取更大进度（`hub.go` L299–357）——MikMok 单服务端写入天然串行，只需避免旧快照覆盖新进度（前端进度请求带时间戳/版本或按 `updated_at` 比较）。
- 退出前 flush 待上报进度，并在下次启动恢复（`watched.go` L65–113）；MikMok 可简化为内存 + `localStorage` 重试队列。
- 历史文件防抖 1.5 秒合并写入、原子写（`hub/log.go` L24–25, L547–620）——MikMok SQLite 写入本身原子，前端上报去抖即可。
- 无痕模式（`hub/log.go` L224–242）——Phase 3 可选。

**可以参考的代码实现**
- `internal/hub/hub.go` L152–178, L266–357。
- `internal/hub/log.go` L184–211, L244–262, L389–441。
- `internal/app/watched.go` L22–113。
- `internal/webclient/static/player.js` L182–216（多时机上报）。

**需要适配 MikMok 的部分**
- 后端：
  - `reportProgress` 更新 `last_played_at`；新增历史快照表（见 5.4）；
  - `markPlay` 可保留，但历史/续播以 `progress` 为准；或把 `/play` 改为 `playing && currentTime >= 2` 后调用；
  - 进度写入支持可选 `clientUpdatedAt` 或版本号，避免乱序请求覆盖（前端按顺序发送，Node 单线程下通常无乱序；仍建议比较 `updated_at`）。
- 前端：
  - `visibilitychange` hidden 时也上报；
  - 进度失败队列（内存 + 可选 localStorage），下次播放/暂停/`online` 时补发；
  - 切页/卸载上报去重（见 4.4）；
  - 历史列表页面（见 5.4）。
- 多设备说明：MikMok 是单服务端，浏览器各设备共享同一份状态，无需额外同步；真正需要补的是“登录会话持久化 + 历史可见 + 数据备份”。

**不建议引入的部分**
- 第三方平台历史上报与合并、剧集进度模型、墓碑时间映射（单服务端不需要）。
- 跨设备 WebSocket 实时同步（Phase 3 如有需要再考虑，非必需）。

**实施成本与优先级**
- 成本：低。
- 优先级：**P0**。

---

### 7.2 多设备进度合并规则（为备份/导入预留）

**MikMok 现状**
- 单 SQLite，写入即最新，天然无冲突（多标签页同时播放同一视频除外，按请求到达顺序覆盖）。
- `preferences.favoriteVideoIds` 整数组 PATCH，存在多标签页互相覆盖风险。

**可直接借鉴的设计思想**
- 合并规则显式化：以 `updatedAt` 新者为准；同集取更大进度；允许“较新的回退/重看”覆盖（红果用 `RewoundAt` 标记，`hub.go` L323–329）。
- 收藏/喜欢以条目为单位合并（并集 + 删除墓碑），而非整数组覆盖。

**可以参考的代码实现**
- `internal/hub/hub.go` L299–357（`mergeItemWith`）。
- `internal/hub/log.go` L425–441（`Forget` 墓碑）。
- `internal/app/hg_sync.go` L1194–1211（`hgBehindAccount`：防止旧进度把账号拉回）。

**需要适配 MikMok 的部分**
- 喜欢/收藏迁到独立表后，整数组覆盖问题自然消失。
- 若 Phase 3 增加“导入备份/WebDAV 恢复”，按以下规则合并进度：
  - 以 `updated_at` 较新者为准；
  - 已完成（`completed=true` 或距结尾 3 秒）且本地也已看完：保留完成态、续播 0；
  - 同一视频两边都未看完：取较新记录的进度（允许用户主动回退），而不是简单取 max；
  - 收藏/喜欢取并集，分类按名称合并去重。

**不建议引入的部分**
- 红果 `RewoundAt`、集数/季、书签/书架等复杂模型。

**实施成本与优先级**
- 成本：低（仅 Phase 3 备份恢复时实现）。
- 优先级：**P2**。

---

### 7.3 服务端数据备份与同步

**MikMok 现状**
- 无导出/导入/云备份接口；文档约定备份 `/app/backend/data` 与 `/app/backend/uploads`（`documents/legacy/system-design.md` L784–793）。
- `remote_sources` 凭据用 `secretsService`（AES-256-GCM，密钥由 `MIKMOK_PASSWORD` 派生，`secretsService.ts` L8–48）加密存 SQLite。
- `app_state` 存 preferences 等键值；`playback_state` 存进度；未来收藏/分类/历史也会在 SQLite。

**可直接借鉴的设计思想**
- 设置备份**信封**：`format/version/exportedAt/platform/appVersion/settings`，导入时校验格式、版本、未知字段（`internal/core/backup.go` L18–25, L103–133）。
- **白名单**可携带字段，绝不携带设备专属/密钥/代理/路径（`portableSettings` L61–80；`keepLocal` `settings_backup.go` L72–111）。
- WebDAV 凭据单独存 `webdav.json`（0600），不进入备份（`settings_backup.go` L172–193）。
- WebDAV 客户端：PROPFIND 探测目录、MKCOL 建目录、PUT/GET、重定向同源校验、坚果云特殊路径、错误信息可读（`internal/davsync/davsync.go`）。
- 备份 bundle 分文件上传；恢复按模块合并而非清空（番茄书架合并恢复，`settings_backup.go` L494–538, L938–995）。
- 登录凭据加密同步需用户口令（AES-GCM + PBKDF2，`davsync` 账号保险库）——MikMok 不建议跨设备同步 MyTube 凭据，凭据留在服务端即可。
- 恢复前二次确认，并提示备份时间/来源（`settings_backup.go` L1020–1022, L1156–1164）。

**可以参考的代码实现**
- `internal/core/backup.go` 全文。
- `internal/app/settings_backup.go` L59–129, L172–219, L938–995。
- `internal/davsync/davsync.go` L26–54, L148–276。
- `internal/core/webdav.go` L120–173。

**需要适配 MikMok 的部分**
- Phase 2 先做**本地导出/导入 JSON**：
  - `GET /api/backup/export`：返回信封 JSON，包含 `preferences`（不含任何凭据）、`likedVideoIds`、`favoriteVideoIds`、`categories` + `videoCategories`、`watchHistory`（可选）、`playbackState`（可选）；
  - `POST /api/backup/import`：校验 `format/version`，白名单过滤，合并策略见 7.2；导入前 `confirm`；
  - 设置页“数据备份”区域：导出文件、导入文件；
  - 不包含：`remote_sources`（含加密凭据）、`mounted_folders`（路径依赖本机/NAS 挂载）、`videos` 索引、上传文件。
- Phase 3 如需云备份：
  - 仅同步用户数据 JSON（上述导出包）到 WebDAV 文件夹（例如 `mikmok-backup.json`）；
  - Node 端实现精简 WebDAV 客户端（PROPFIND/MKCOL/PUT/GET，Basic Auth，超时与大小上限，同源重定向校验）；
  - WebDAV 配置单独存文件（0600），不进入导出包；密码不随备份走；
  - 不做自动定时双向同步，先做手动“上传/恢复”，避免冲突；
  - 若未来要同步 MyTube 远程源配置，需用户口令加密且默认关闭。
- 容器部署说明：完整备份仍建议直接备份 `data/`（SQLite）与 `uploads/`；导出/导入用于迁移偏好与用户数据。

**不建议引入的部分**
- 伴侣服务、局域网配对、mDNS 发现、X25519/AES-GCM 通道（`internal/companion`、`companiond`）。
- 同步平台登录 Cookie、插件历史、TVBox 订阅、书源等。
- 自动后台双向同步（冲突复杂，收益低）。

**实施成本与优先级**
- 成本：导出/导入中；WebDAV 高。
- 优先级：导出/导入 **P1（Phase 2 末）**；WebDAV 云备份 **P2（Phase 3）**。

---

### 7.4 局域网伴侣与多端形态

**MikMok 现状**
- MikMok 本身是服务端 + Web 客户端：手机、平板、电脑访问同一地址即天然多端；所有状态在服务端。
- 缺口是访问安全（登录会话持久化、CSRF 覆盖、HTTPS 反代建议）和 PWA 安装体验（`documents/legacy/system-design.md` L36–37, L783）。

**可直接借鉴的设计思想**
- 无。MyDouyin 的伴侣/配对是原生客户端生态的产物；MikMok 不需要在浏览器之间再做一层配对。
- 可借鉴的只有“恢复/上传前提示”“错误信息可读”等体验细节。

**可以参考的代码实现**
- `internal/companion/`、`internal/companiond/`（仅了解，不建议移植）。

**需要适配 MikMok 的部分**
- 无。把精力放在 Phase 1 的鉴权闭环（会话持久化、CSRF、登录速率限制）与 PWA（manifest、图标、`display: standalone`、安全区）上，收益远高于伴侣同步。

**不建议引入的部分**
- 伴侣服务端、配对码、TV 客户端、局域网发现、端到端加密通道。

**实施成本与优先级**
- 成本：不适用。
- 优先级：**不建议**。

---

## 8. 许可证与合规建议（落地清单）

1. 本文档只提供设计分析；实际实现应在 MikMok 技术栈内**重新编写**，不复制 MyDouyin 的 Go/Swift/JS 源码。
2. 若未来确需复制少量 Apache-2.0 代码：
   - 在 MikMok 根目录补 `LICENSE`（Apache-2.0 或兼容许可证）；
   - 新增 `NOTICE` 或在相关文件保留 `Copyright 2026 margbug01` 与 Apache-2.0 声明；
   - 标注修改过的文件；
   - 避免使用带有额外第三方声明的文件（如 `internal/webclient/static/hls.min.mjs`、`internal/live`/`bili`/`dy` 中源自 MIT 项目的部分），除非同时保留对应声明。
3. `.dockerignore` 增加 `references`，避免参考仓库进入镜像；检查 `tsconfig` / 打包脚本也不扫描 `references/`。
4. 文档中引用的 MyDouyin 文件路径均以 `references/MyDouyin-main/` 为根。

---

## 9. 分阶段建议

### 9.1 建议纳入 Phase 2 的功能

按建议实施顺序：

| 顺序 | 功能 | 类型 | 成本 | 说明 |
|------|------|------|------|------|
| 1 | 播放状态机 + 错误重试 + 请求中止/代数丢弃 | 前端稳定性 | 中 | 解决错误无提示、快速切换脏状态 |
| 2 | 单击暂停/双击喜欢消歧 + 长按 2x + 后台暂停 | 播放器交互 | 低 | 一次重构点击状态机，避免反复改 |
| 3 | 喜欢/收藏分离 + 独立数据表 + 迁移 | 内容组织 | 中 | 解除 `preferences` 整数组覆盖，支撑筛选 |
| 4 | 观看历史（快照表 + 列表/删除/清空 API + 页面） | 内容组织 | 低–中 | 补齐历史闭环，与进度上报口径统一 |
| 5 | 进度可靠性（`last_played_at` 更新、观看阈值、失败重试队列、`visibilitychange`） | 跨设备/持久化 | 低 | 与历史、续播共用 |
| 6 | Feed 列表附带进度/喜欢/收藏/分类；详情预取 + 缓存 | 预加载 | 低 | 消除信息卡等待与续播跳变 |
| 7 | 缩略图长缓存 + 版本参数 + 下一张封面预取 | 缓存 | 低 | 减少 NAS 回源，提升滑动观感 |
| 8 | 视频加载事件重套倍速 + 显式 `unload` + 卸载去重 | 播放器/生命周期 | 低 | 浏览器兼容性修复 |
| 9 | 滑动速度判定 + 目标卡提前激活 | Feed 调度 | 低 | 松手即播 |
| 10 | 纯净模式 + 画面缩放 + 倍速菜单增强 | 播放器交互 | 低 | 成本低、体感明显 |
| 11 | Feed 分页（cursor/limit/hasMore）+ 倒数提前加载 | Feed 调度 | 中 | 库大或远程源多时必需 |
| 12 | 本地分类（表 + CRUD + 视频归类 + 筛选） | 内容组织 | 中 | 需同时决定重扫改 upsert 或独立无 FK 表 |
| 13 | 筛选上下文与入口（`/feed?filter=`、收藏页三 tab、分类管理） | 内容组织/导航 | 中 | 与 3/4/11/12 联动 |
| 14 | 数据导出/导入 JSON（不含凭据） | 备份 | 中 | Phase 2 末完成，为 Phase 3 云备份打底 |
| 15 | 重扫改 upsert + 缺失标记（替代整目录 delete+insert） | 数据健壮性 | 中 | 保护用户数据与缩略图/进度关联，建议与 12 一起做 |

> 若 Phase 2 容量有限，P0 必做为 1–10、14；11–13、15 可视库规模与排期调整。

### 9.2 建议推迟到 Phase 3 的功能

| 功能 | 理由 |
|------|------|
| WebDAV 云备份（手动上传/恢复） | 需新增 WebDAV 客户端与冲突/合并策略；先验证导出/导入 |
| 远程 MyTube 流的分块缓存与重试增强 | 本地直读无需缓存；远程弱网体验需单独设计预算与失效 |
| 多设备进度合并规则（备份恢复时） | 依赖导出/导入或云备份落地 |
| 无痕模式（不记录历史/进度） | 隐私增强，非核心路径 |
| 收藏夹/分组（favorite folders） | 喜欢/收藏两态稳定后再扩展 |
| 双指捏合切换纯净模式、键盘快捷键扩展（J 等） | 锦上添花 |
| 画面旋转、缩放每视频独立记忆 | 低频需求 |
| PWA 离线壳 / Service Worker 缓存缩略图与列表 | 依赖媒体链路与缓存策略稳定（`documents/legacy/system-design.md` 已列为后续） |
| 服务端图片/远程缩略图代理缓存 | 需先确认上游缓存头；Phase 3 再评估 |
| 多实例/多服务器同步 | 单实例私有部署为主，非当前目标 |

### 9.3 不建议引入的技术和架构

1. **原生播放器/解码器相关**：AVPlayer/AVPlayerLayer、MyGo 视频视图、DASH/FLV/TS/fMP4 解析、HEVC 探测与回退、HLS + hls.js、自研回环代理、双路音频同步、响度均衡、PiP、后台音频、投屏/分屏/多窗口。
2. **桌面端系统能力**：伴侣服务（`internal/companion`、`companiond`）、配对码、mDNS/子网发现、X25519/AES-GCM 通道、WebDAV 账号保险库（登录凭据跨端同步）、托盘/老板键/隐身模式/窗口透明置顶。
3. **抖音业务链路**：签名 WebView、扫码/网页登录、推荐流过滤/屏蔽、评论/弹幕/私信/分享/关注、直播、图文帖子、章节/选集/线路/清晰度/音轨切换、红果/番茄/番茄小说/B站/YouTube/TVBox 等其它模式。
4. **不适合本地 NAS 的缓存策略**：Node 端 24/64 MiB 视频分块内存缓存（小内存 NAS 不划算）、JSON 文件替代 SQLite、多份按模式划分的磁盘快照、自研图片解码/内存缓存/磁盘 LRU（浏览器已处理）。
5. **不匹配的产品机制**：第三方平台观看历史上报与合并、站点历史墓碑/清除时间映射、多来源推荐去重（feed-seen 3000）、跨平台统一搜索/历史面板。
6. **重型状态库/队列**：为单用户本地视频引入消息队列、Redis、WebSocket 同步（当前无此需求）。

### 9.4 具体涉及的 MikMok 文件和模块

#### 前端

| 文件 | 计划改动 | 对应章节 |
|------|----------|----------|
| `frontend/src/pages/Feed.tsx` | 点击/双击/长按手势重构；速度判定与提前激活；显式 `unload`；错误态与重试；纯净化/缩放/长按倍速 UI；详情与封面预取；分页加载；筛选上下文（`filter` 参数）；续播使用 feed 内进度；`visibilitychange` 上报 | 3.1–3.7, 4.1–4.5, 6.3 |
| `frontend/src/hooks/useFeedPlayback.ts`（建议新增） | 播放阶段状态机、代数、重试、进度上报去重与重试队列 | 3.7, 4.4, 7.1 |
| `frontend/src/store/uiStore.ts` | 增加 `isPureMode`、`videoScale`、`likedIds`（或改为服务端查询）、`boostRate`、筛选状态；移除/迁移 `favoriteIds` 整数组逻辑 | 3.2, 3.4, 3.5, 5.3 |
| `frontend/src/pages/Favorites.tsx` | 改为服务端列表 API；喜欢/收藏/历史三 tab；进度条、时间、删除；空状态 | 5.3, 5.4 |
| `frontend/src/pages/History.tsx`（建议新增） | 历史列表、继续播放、单条删除、清空确认 | 5.4 |
| `frontend/src/pages/CategoryManager.tsx` 或并入 `Settings.tsx` / `FolderBrowser.tsx` | 分类新建/改名/删除/排序、计数 | 5.1, 5.2 |
| `frontend/src/pages/FolderVideos.tsx`、`Author.tsx` | “播放”按钮带筛选上下文；显示分类/喜欢/收藏 | 5.2 |
| `frontend/src/pages/Settings.tsx` | 播放偏好增加纯净模式默认、画面缩放、双击喜欢开关、后台暂停；数据导出/导入；分类管理入口 | 3.2–3.5, 7.3 |
| `frontend/src/components/BottomNav.tsx` | 导航项调整（收藏页承载历史 tab 或新增入口） | 5.2 |
| `frontend/src/api/client.ts` | `apiRequest` 支持 `AbortSignal`；可选进度失败队列 | 4.4 |
| `frontend/src/styles/global.css` | 缩放样式、纯净化样式、红心动画、底部细进度条、缓冲提示、错误态 | 3.2–3.5, 5.2 |
| `frontend/src/App.tsx` | 路由：`/history`、分类管理（如独立页）；`/feed` 保持 | 5.2, 5.4 |

#### 后端

| 文件 | 计划改动 | 对应章节 |
|------|----------|----------|
| `backend/src/routes/videos.ts` | Feed 分页/筛选/附带进度与标记；喜欢/收藏接口；缩略图缓存头与版本；详情返回新字段 | 4.3, 5.3, 6.2, 6.3 |
| `backend/src/routes/history.ts`（建议新增） | 历史列表/删除/清空 | 5.4 |
| `backend/src/routes/categories.ts`（建议新增） | 分类 CRUD、视频归类 | 5.1 |
| `backend/src/routes/backup.ts`（建议新增） | 导出/导入 JSON 信封 | 7.3 |
| `backend/src/routes/preferences.ts` | 逐步废弃 `favoriteVideoIds`（保留兼容读取）；新增纯净化/缩放/开关等偏好字段 | 5.3, 3.4, 3.5 |
| `backend/src/routes/stream.ts` | 显式 `HEAD` 处理；可选的远程流重试/缓存（Phase 3） | 4.2, 6.4 |
| `backend/src/services/library/playbackState.ts` | 更新 `last_played_at`、观看阈值、进度合并/版本比较；历史快照联动 | 4.5, 5.4, 7.1 |
| `backend/src/services/library/historyService.ts`（建议新增） | 历史快照表读写、分页、删除 | 5.4 |
| `backend/src/services/library/videoIndex.ts` | 重扫由 delete+insert 改为 upsert + 缺失标记（`hidden`）；Feed 查询 join 进度/标记/分类；分页与排序 | 4.3, 5.1, 6.3 |
| `backend/src/services/library/mediaLibrary.ts` | 透传新查询与历史/分类服务 | 5.1, 5.4 |
| `backend/src/services/library/categoriesService.ts`（建议新增） | 分类 CRUD、归一化、视频归类、重命名/删除级联 | 5.1 |
| `backend/src/services/preferences/preferencesService.ts` | 新偏好字段；移除整数组收藏写入（迁移后） | 3.4, 3.5, 5.3 |
| `backend/src/services/integrations/mytubeAdapter.ts` | 远程视频详情预取/缓存配合；缓存失效点确认；远程列表与本地分页合并策略 | 4.2, 4.3 |
| `backend/src/services/integrations/videoIds.ts` | 保持 canonical id 作为用户数据主键 | 5.1, 5.3 |
| `backend/src/db/index.ts` | 新表：`video_likes`、`video_favorites`、`categories`、`video_categories`、`watch_history`；`videos` 增加 `hidden`/`updated_at`（若做软删除） | 5.1, 5.3, 5.4 |
| `backend/src/services/media/thumbnailService.ts` | 缩略图与版本/重扫清理策略确认 | 6.2 |
| `backend/src/utils/proxy.ts` | 远程缩略图/流响应头过滤与缓存头（确认不透传敏感头） | 6.2, 6.4 |
| `.dockerignore` | 增加 `references` | 1.2 |
| `documents/legacy/api-endpoints.md`、`documents/legacy/system-design.md` | 同步更新新接口、表结构、Feed 会话/分页与阶段规划 | 全篇 |

#### 文档

| 文件 | 改动 |
|------|------|
| `documents/mydouyin-reference-analysis.md` | 本文（新增） |
| `documents/legacy/api-endpoints.md` | 补充历史、分类、喜欢/收藏、备份、Feed 分页参数 |
| `documents/legacy/system-design.md` | 补充新表、重扫 upsert、历史/分类、Phase 2/3 范围 |

---

## 10. 附：功能对照总表

| 功能 | MikMok 现状 | MyDouyin 做法 | 建议 | 成本 | 优先级 |
|------|-------------|---------------|------|------|--------|
| 上下滑动 | 距离阈值 72px，动画后切换 | 位移 28% + 速度阈值，提前 300ms 激活 | 加速度判定与提前激活 | 低 | P0 |
| 双击喜爱 | 无 | 双击爆心 + 喜欢，280ms 消歧，可配置 | 喜欢/收藏分离后实现 | 低–中 | P0 |
| 单击暂停 | 先显示控制栏再暂停 | 280ms 消歧后切换暂停 | 重构点击状态机 | 低 | P0 |
| 纯净模式 | 仅自动隐藏 | 显式清屏 + 细进度条 + 多入口 | 显式状态 + 持久化开关 | 低 | P1 |
| 视频缩放 | 固定 cover | 7 档 + 横竖屏策略 | CSS 档位 + 默认策略 | 低 | P1 |
| 倍速 | 0.5–2x 持久化 | 加载事件重套 + 长按 2x + 速率钳制 | 补加载事件重套与长按 2x | 低 | P0/P1 |
| 播放状态管理 | 多个布尔/ref，无错误重试 | 显式阶段状态机 + 代数 + 自愈 | 抽 hook/reducer，加错误重试 | 中 | P0 |
| 三槽位管理 | keyed 三卡，等价三槽 | 3 槽位环 + 保留 prev | 修小列表 key，显式 unload | 低 | P1 |
| 下一条预加载 | next 700ms 后 preload=auto | 封面/连接/流三层 + 带宽保护 | 详情/封面预取 + 带宽感知 | 低–中 | P0/P1 |
| 分页提前请求 | 全量返回 hasMore=false | cursor + 倒数第 2 条预取 | 分页 + 提前 2–3 条加载 | 中 | P1 |
| 快速切换释放 | React 卸载，无显式 unload | unload + 代数丢弃 + 保存进度 | 显式 unload + abort + 去重 | 低–中 | P0 |
| 本地分类 | 无 | 独立 store，多分类，CRUD | 独立表 + CRUD + 筛选 | 中 | P1 |
| 分类入口 | 4 项底部导航 | 全部/喜欢/收藏/分类 + 开始刷播 | filter 上下文 + 收藏页 tab | 中 | P1 |
| 喜欢/收藏 | 单一前端收藏数组 | liked/saved 分离 + 收藏夹 | 独立表 + 迁移 + API | 中 | P0 |
| 观看历史 | 仅有 playback_state | 统一时间线 + 删除/清空 | 历史快照表 + API + 页面 | 低–中 | P0 |
| 视频数据缓存 | SQLite + 30s 远程缓存 | 24h 快照 + 原子写 | 前端快照缓存 | 低 | P1 |
| 封面缓存 | 双尺寸 JPG，无长缓存头 | 内存/磁盘预算 + 预取 | 长缓存头 + 版本 + 预取 | 低 | P0 |
| 元数据预加载 | 仅当前卡详情 | PlaySession 即带进度 | Feed 带进度 + 详情预取 | 低 | P0 |
| 弱网/NAS | 420ms loading，无错误重试 | 300ms 拖动缓冲 + 分块缓存 + 重试 | 错误重试 + 缓冲提示；远程缓存 P3 | 低–中 | P0/P2 |
| 内存预算 | 3 个 video，无缓存上限 | 明确条数/字节/并发上限 | 新缓存均设上限 | 低 | P1 |
| 历史持久化/续播 | 服务端 SQLite，跨设备共享 | 本地日志 + 合并 + 待上报队列 | 补历史可见与上报可靠性 | 低 | P0 |
| 多设备合并 | 单服务端无冲突 | 时间/进度合并规则 | 备份恢复时使用 | 低 | P2 |
| 备份/同步 | 无导出 API | 信封备份 + WebDAV + 加密 | 先导出/导入，再评估 WebDAV | 中/高 | P1/P2 |
| 局域网伴侣 | 不需要（Web 多端） | 伴侣服务 + 配对 | 不引入 | — | 不建议 |
