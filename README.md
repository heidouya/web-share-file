# web-share-file

> 开源、纯浏览器的跨设备临时文件互传工具：电脑 ↔ 手机双向传文件，无需安装客户端。
> 以 **WebRTC P2P 点对点传输** 为核心，后端仅作信令服务；设备直连失败时通过 WebSocket 中继兜底，**不做长期网盘存储、无账号系统**。

- 协议：MIT
- 定位：自托管优先、局域网优先；适合个人日常自用，也可开放给其他自托管爱好者。
- 当前版本：v1.0

---

## 目录

- [功能清单](#v10-功能清单)
- [不做的功能](#v10-不做的功能)
- [项目目录结构](#项目目录结构)
- [基础架构与传输原理](#基础架构与传输原理)
- [本地开发](#本地开发)
- [部署教程](#部署教程)
- [配置说明](#配置说明)
- [安全与风险提示](#安全与风险提示)
- [浏览器兼容性](#浏览器兼容性)
- [从零实现开发教程](./docs/README.md)

---

## v1.0 功能清单

### 核心传输

1. 同一房间内设备双向发送文件（电脑发手机、手机发电脑）。
2. 优先局域网 WebRTC 直传；跨网络尝试设备直连；直连失败走后端 WebSocket 中继兜底。
3. 文件分片流式传输，带传输进度条，避免一次性把整文件读进内存。
4. 支持拖拽上传 + 点击选择文件上传。
5. 传输完成后服务端不保留文件，自动清理，不持久保存。

### 房间与连接

6. 随机生成较长房间 ID 作为会话标识；页面展示房间二维码，手机扫码直接加入。
7. 可选房间密码校验，不知道密码无法加入。
8. 房间超时自动销毁，超时时间可通过环境变量配置。
9. 页面展示当前房间内已连接的设备列表。

### 页面 UI 与体验

10. 响应式布局，同时适配电脑浏览器与手机移动端浏览器。
11. 传输成功 / 失败提示，错误信息友好展示。
12. 简单的深色 / 浅色模式切换。

### 部署 & 配置

13. 环境变量配置：服务端口、房间超时时间、是否开启中继、TURN 服务配置。
14. 配套 Docker、docker-compose 一键自托管部署方案。
15. 支持外部反向代理（Caddy / Nginx）HTTPS，并做 CORS 安全配置。

### 安全限制

16. 禁止无限制跨域；房间为一次性临时会话设计。
17. 单文件大小上限可配置，防止超大文件拖垮服务。
18. README 写明风险：公网部署中继会消耗服务器带宽，敏感文件建议局域网内使用。

## v1.0 不做的功能

> 以下功能明确不在 v1.0 范围内，请勿在当前版本寻找：

- 断点续传、文件分片重传
- 文件夹批量上传
- 用户注册登录、持久化文件存储
- 复杂权限管理、文件分享有效期自定义
- 内置 TURN 服务器（只支持填写外部公共 / 自建 TURN）

---

## 项目目录结构

```
web-share-file/
├── Dockerfile                  # 多阶段构建：编译 + 运行
├── docker-compose.yml          # 一键自托管编排
├── .env.example                # 环境变量样例
├── package.json
├── tsconfig.json               # 编辑器 / 全量类型检查
├── tsconfig.server.json        # 服务端编译配置
├── tailwind.config.js
├── postcss.config.js
├── server/                     # 后端：Fastify 信令 + 中继
│   └── src/
│       ├── index.ts            # 应用入口：静态资源、房间 API、装配
│       ├── config.ts           # 环境变量读取与校验
│       ├── types.ts            # 信令协议类型定义
│       ├── rooms.ts            # 内存房间管理器：密码、设备列表、TTL 回收
│       └── signaling.ts        # WebSocket 信令转发与中继兜底
├── frontend/                   # 前端：TypeScript 原生 + Tailwind
│   └── src/
│       ├── main.ts             # 入口：创建/加入房间、会话编排
│       ├── types.ts            # 前端协议与传输记录类型
│       ├── signaling.ts        # WebSocket 客户端（信令 + 中继二进制）
│       ├── webrtc.ts           # RTCPeerConnection 与数据通道管理
│       ├── transfer.ts          # 分片收发、进度统计、通道兜底
│       ├── ui.ts               # DOM 渲染、主题、二维码、提示消息
│       └── styles.css           # Tailwind 入口样式
└── public/                     # 编译后的前端静态资源目录
    └── index.html
```

### 技术约定

- **前端**：TypeScript + 原生 HTML + Tailwind CSS，不引入 React / Vue 等重型框架；使用 File API、Stream / Blob、WebRTC、WebSocket；支持二维码扫码加入会话。
- **后端**：Fastify（Node.js）；第一版不使用数据库，房间与连接状态放内存，服务重启全部清空。
- **协议**：MIT。

---

## 基础架构与传输原理

### 整体架构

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

### 一次传输的完整流程

1. **创建 / 加入房间**：浏览器打开页面后，通过 HTTP 创建房间或输入房间 ID（+ 可选密码）加入；随后与后端建立 WebSocket 连接。
2. **信令交换**：同房间内的设备通过后端转发彼此的 WebRTC SDP 描述与 ICE candidate，协商网络直连所需的信息。
3. **建立 P2P 通道**：直连建立后，设备之间建立 WebRTC 数据通道（`ordered` 可靠通道）。局域网内优先直连，跨网络借助 STUN / 外部 TURN 辅助打通直连。
4. **分片传输**：发送方用 `File.slice()` 按 256KB 分片读取文件，先发送元信息（文件名、大小、类型），再依次发送二进制分片，最后发送完成信号；接收端实时统计已收字节并更新进度条。
5. **中继兜底**：若直连不可用且服务端开启中继，控制消息走 WebSocket 文本帧、文件分片走 WebSocket 二进制帧，由后端转发给目标设备。后端只在内存中转发，不写磁盘。
6. **保存 / 丢弃**：接收完成后，接收端把分片在内存中合并为 Blob，进入「待保存」状态；由用户显式点击「保存」生成对象 URL 触发浏览器下载，或点击「丢弃」释放内存。传输过程中双方均可「取消」，并通过控制消息通知对端中止传输。
7. **会话回收**：房间状态全部存内存；超过 TTL 无活跃连接后由回收器销毁；服务重启后所有房间自动清空。

### 通道选择策略

- 发送文件时优先使用已打开的 WebRTC 数据通道。
- 直连通道未就绪、但服务端开启中继时，回退到 WebSocket 中继。
- 两者都不可用时，该条传输标记为失败并给出友好提示。

> 说明：v1.0 不做断点续传，传输中断后需要重新发送；接收端在用户点击「保存」前于内存中暂存分片与 Blob。

---

## 本地开发

### 前置要求

- Node.js 22+（推荐 22 LTS）
- npm 10+

### 安装与运行

```bash
# 安装依赖
npm install

# 开发模式：分别开三个终端
npm run dev:server   # Fastify 服务端（tsx watch）
npm run dev:client   # 前端 TS 打包监听（esbuild）
npm run dev:css      # Tailwind CSS 监听编译

# 生产构建并启动
npm run build        # 编译服务端 + 打包前端 + 编译样式
npm start            # 运行 dist/server/index.js
```

默认监听 `http://localhost:3000`，可通过环境变量覆盖。

---

## 部署教程

### 方式一：Docker Compose（推荐自托管）

```bash
# 1. 准备环境变量
cp .env.example .env
# 按需编辑 .env（端口、房间超时、中继、TURN、大小上限、跨域来源）

# 2. 构建并后台启动
docker compose up -d --build

# 查看日志 / 停止
docker compose logs -f
docker compose down
```

容器内服务监听 `3000` 端口，默认映射到宿主 `3000`，可在 `docker-compose.yml` 中修改左侧端口。

### 方式二：源码 / 裸机部署

```bash
npm ci
npm run build
npm start
```

建议用 `systemd`、`pm2` 或进程守护工具托管 `node dist/server/index.js`，并通过反向代理提供 HTTPS。

### 反向代理 HTTPS

> 浏览器在非 HTTPS（非安全上下文）下可能限制部分 WebRTC / 文件能力，公网暴露务必走 HTTPS。反向代理需要正确转发 WebSocket 升级请求。

#### Caddy（自动 HTTPS）

```caddyfile
share.example.com {
    reverse_proxy localhost:3000
}
```

Caddy 会自动处理 WebSocket 升级与 TLS 证书。

#### Nginx

```nginx
server {
    listen 443 ssl;
    server_name share.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

## 配置说明

所有配置均通过环境变量注入，样例见 [`.env.example`](.env.example)。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 服务监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，容器内保持 `0.0.0.0` |
| `ROOM_TTL_MINUTES` | `30` | 房间空闲超时（分钟），超时自动销毁 |
| `ROOM_ID_LENGTH` | `10` | 随机房间 ID 长度 |
| `RELAY_ENABLED` | `true` | 是否开启后端 WebSocket 中继兜底 |
| `MAX_FILE_SIZE_MB` | `500` | 单文件大小上限（MB） |
| `TURN_URL` | 空 | 外部 TURN 地址，多个用英文逗号分隔，如 `turn:host:3478?transport=udp` |
| `TURN_USERNAME` | 空 | TURN 用户名 |
| `TURN_CREDENTIAL` | 空 | TURN 凭证 |
| `CORS_ORIGIN` | 空 | 允许的跨域来源，留空表示仅同源；公网部署请填写具体域名，多个用逗号分隔 |

### TURN 说明

- 本项目**不内置 TURN 服务器**，只读取你填写的外部公共 / 自建 TURN 配置。
- 纯局域网直连通常不需要 TURN；跨运营商 / 严格 NAT 环境下，配置可用的 TURN 能提高直连成功率。

---

## 安全与风险提示

- **中继消耗带宽**：公网部署且开启中继时，文件分片会经过你的服务器，消耗带宽与瞬时内存；大文件场景不建议长期暴露在公网。
- **敏感文件**：涉及隐私、敏感的文件建议仅在可信局域网内传输。中继通道中的数据虽不落盘，但会短暂经过服务器内存。
- **无持久存储**：第一版房间与连接状态仅存内存，服务重启即清空；服务端不提供文件下载链接与长期保存。
- **跨域限制**：未配置 `CORS_ORIGIN` 时关闭跨域访问；公网部署请显式填写前端来源域名，避免无限制跨域。
- **HTTPS 必需**：公网访问请通过反向代理提供 HTTPS，否则浏览器可能限制 WebRTC、文件选择等能力。
- **密码为临时校验**：房间密码仅用于本次会话加入校验，明文保存在内存中，不要把它当作高强度访问控制手段。

---

## 浏览器兼容性

- 桌面端：Chrome / Edge / Firefox / Safari 较新版本。
- 移动端：iOS Safari、Android Chrome 较新版本。
- 依赖 WebRTC、RTCDataChannel、File API、Blob、WebSocket；旧版本浏览器（如 IE）不支持。

## License

[MIT](./LICENSE) © heidouya
