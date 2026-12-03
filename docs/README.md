# 从零实现 web-share-file：开发教程

本教程带你从零动手，做出一个**纯浏览器、跨设备临时互传文件**的 Web 应用：电脑 ↔ 手机双向传文件，无需安装客户端，不做长期网盘存储、无账号系统。

- 核心通道：**WebRTC P2P 直连**；直连不可用时由后端 **WebSocket 中继兜底**。
- 后端：Fastify（Node.js）+ WebSocket，房间与连接状态全部存内存，重启即清空，**不落盘任何文件**。
- 前端：TypeScript + 原生 HTML + Tailwind CSS，不引入 React / Vue 等框架。

> 教程代码与仓库源码一一对应、可直接复制运行。若后续源码迭代，完整可运行版本以仓库 `server/src`、`frontend/src` 为准。

---

## 你需要的前置知识

- 懂 HTML / CSS / JavaScript 基础，看得懂 TypeScript 类型标注。
- 知道 `fetch`、`WebSocket`、`File` / `Blob` / `ArrayBuffer` 等浏览器 API 的作用即可，WebRTC 部分会在对应章节讲解。
- 本地装有 Node.js 22+、npm 10+。

不需要预先掌握：WebRTC 打洞流程、Fastify 插件体系、Tailwind 配置——这些都会在对应章节展开。

---

## 整体架构

```
                ┌──────────────────────────────┐
                │        浏览器 A（电脑）         │
                │  信令客户端 / WebRTC / 传输层   │
                └───────────────┬──────────────┘
                                │ ① WebSocket 信令（SDP / ICE）
                                │ ② 文件数据：优先 WebRTC 数据通道直连
                                ▼
                ┌──────────────────────────────┐
                │   Fastify 后端（仅信令 + 中继） │
                │  · 内存房间 / 设备在线状态      │
                │  · 转发 WebRTC 信令            │
                │  · 直连失败时中继转发二进制     │
                │  · 不落盘、不长期存储          │
                └───────────────┬──────────────┘
                                │ ① WebSocket 信令
                                │ ② 文件数据：直连失败时走中继
                                ▼
                ┌──────────────────────────────┐
                │        浏览器 B（手机）         │
                └──────────────────────────────┘
```

三条数据流：

1. **信令**：设备之间不直接交换网络信息，而是把 WebRTC 的 `offer / answer / ICE candidate` 发给后端，由后端转发给目标设备。
2. **直连数据**：信令协商成功后，设备之间建立 WebRTC 数据通道，文件分片优先走这条通道。
3. **中继兜底**：直连通道没就绪时，控制消息走 WebSocket 文本帧，文件分片走 WebSocket 二进制帧，由后端原样转发，不写磁盘。

---

## 章节阅读顺序

建议按编号顺序阅读，后面的章节依赖前面的类型与模块。

### 一、工程准备

| 章节 | 主题 | 对应源码 |
| --- | --- | --- |
| [01 · 工程脚手架与构建配置](./01-scaffolding.md) | 目录结构、依赖、npm 脚本、TypeScript / Tailwind 配置 | `package.json`、`tsconfig*.json`、`tailwind.config.js`、`postcss.config.js` |
| [02 · 前后端协议与类型定义](./02-protocol-types.md) | 房间、设备、信令、中继、传输记录的消息形状与状态枚举 | `server/src/types.ts`、`frontend/src/types.ts` |

### 二、后端（Fastify 信令 + 中继）

| 章节 | 主题 | 对应源码 |
| --- | --- | --- |
| [03 · 运行配置与环境变量](./03-backend-config.md) | 端口、TTL、中继开关、大小上限、TURN、CORS 的读取与校验 | `server/src/config.ts` |
| [04 · 内存房间管理器](./04-backend-rooms.md) | 创建 / 加入 / 离开房间、设备列表、随机 ID、超时回收 | `server/src/rooms.ts` |
| [05 · WebSocket 信令与中继转发](./05-backend-signaling.md) | `join / signal / relay / leave` 消息处理、广播、二进制分片转发 | `server/src/signaling.ts` |
| [06 · Fastify 入口装配](./06-backend-entry.md) | CORS、静态资源、健康检查、配置下发、建房路由、注册信令 | `server/src/index.ts` |

### 三、前端（原生 TypeScript）

| 章节 | 主题 | 对应源码 |
| --- | --- | --- |
| [07 · 前端 WebSocket 客户端](./07-frontend-signaling.md) | 连接建立、文本 / 二进制分发、消息发送与关闭 | `frontend/src/signaling.ts` |
| [08 · WebRTC 连接管理](./08-frontend-webrtc.md) | PeerConnection、数据通道、offer/answer/ICE、避免双向发起、发送背压 | `frontend/src/webrtc.ts` |
| [09 · 文件分片收发与状态管理](./09-frontend-transfer.md) | 选文件预检、分片发送、接收归属、保存 / 丢弃 / 取消、中继兜底 | `frontend/src/transfer.ts` |
| [10 · UI 渲染与交互](./10-frontend-ui.md) | 视图切换、设备列表徽标、传输记录与进度条、操作按钮、提示、主题、二维码 | `frontend/src/ui.ts` |
| [11 · 入口编排与页面绑定](./11-frontend-main.md) | 加载配置、ICE 服务器、消息分发、组装各模块、文件选择 / 拖拽、离开、扫码直达 | `frontend/src/main.ts` |
| [12 · 页面结构](./12-frontend-html.md) | 首页与房间视图、表单、上传区、传输列表、头部图标 | `public/index.html`、`frontend/src/styles.css` |

### 四、部署与上线

| 章节 | 主题 | 对应源码 |
| --- | --- | --- |
| [13 · Docker 与 docker-compose 部署](./13-deploy-docker.md) | 多阶段镜像构建、compose 编排、环境变量 | `Dockerfile`、`docker-compose.yml`、`.env.example` |
| [14 · 反向代理 HTTPS 与 WebSocket](./14-deploy-reverse-proxy.md) | Caddy / Nginx 反代、WebSocket 升级、HTTPS 与 CORS 注意事项 | 部署配置 |
| [15 · 易错点、兼容性与已知边界](./15-pitfalls.md) | 安全上下文、WebRTC 回退、背压缓冲、二进制归属、直连取消、不落盘边界 | 跨模块 |

---

## 本地运行速览

```bash
npm install

# 开发模式：分别开三个终端
npm run dev:server   # Fastify 服务端（tsx watch）
npm run dev:client   # 前端 TS 打包监听（esbuild）
npm run dev:css      # Tailwind CSS 监听编译

# 生产构建并启动
npm run build
npm start
```

默认监听 `http://localhost:3000`。

---

## v1.0 明确不做的范围

> 教程聚焦当前版本实现，以下功能不在范围内，阅读时不要期待：

- 断点续传、分片重传；
- 文件夹批量上传；
- 用户注册登录、持久化文件存储；
- 复杂权限、分享有效期自定义；
- 内置 TURN 服务器（只支持填写外部公共 / 自建 TURN）。

更多背景与部署说明见仓库根目录 [README.md](../README.md)。
