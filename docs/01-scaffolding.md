# 01 · 工程脚手架与构建配置

## 目标

把项目骨架搭起来：确定前后端目录划分、安装依赖、配置 TypeScript 编译、esbuild 前端打包、Tailwind CSS 编译，并定义好 `npm run` 脚本。完成这一章后，目录可以独立于业务代码存在，后续章节的源码都放进这套骨架里。

## 目录结构

```
web-share-file/
├── server/                     # 后端源码（Node.js + Fastify + TypeScript）
│   └── src/
│       ├── index.ts            # 应用入口
│       ├── config.ts           # 环境变量读取
│       ├── types.ts            # 信令协议类型
│       ├── rooms.ts           # 内存房间管理器
│       └── signaling.ts        # WebSocket 信令 + 中继
├── frontend/                   # 前端源码（TypeScript，无框架）
│   └── src/
│       ├── main.ts            # 入口编排
│       ├── types.ts            # 前端协议与传输记录类型
│       ├── signaling.ts        # WebSocket 客户端
│       ├── webrtc.ts          # WebRTC 连接管理
│       ├── transfer.ts         # 分片收发与状态管理
│       ├── ui.ts               # DOM 渲染与交互
│       └── styles.css          # Tailwind 入口
├── public/                     # 前端静态资源（HTML + 编译产物）
│   ├── index.html
│   └── assets/                 # esbuild / Tailwind 产物（不提交）
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── package.json
├── tsconfig.json
├── tsconfig.server.json
├── tailwind.config.js
└── postcss.config.js
```

设计取舍：

- **后端用 TypeScript 编译成 Node 可执行 JS**（`dist/server`），前端用 esbuild 打成单个 `app.js`。
- **`public/assets/` 下的编译产物不进 Git**，由构建命令生成；`public/index.html` 本身要提交。
- 前后端各有一份 `types.ts`，描述同一套消息形状，后面 [02 章](./02-protocol-types.md) 展开。

## 1. 初始化 `package.json`

项目是 ESM（`"type": "module"`），脚本分三类：后端编译、前端打包、样式编译。

```json
{
  "name": "web-share-file",
  "version": "1.0.0",
  "description": "Open-source, browser-only cross-device file transfer over WebRTC P2P, with a lightweight Fastify signaling/relay backend.",
  "license": "MIT",
  "type": "module",
  "main": "dist/server/index.js",
  "scripts": {
    "build:server": "tsc -p tsconfig.server.json",
    "build:client": "esbuild frontend/src/main.ts --bundle --minify --sourcemap --target=es2020 --outfile=public/assets/app.js",
    "build:css": "tailwindcss -i frontend/src/styles.css -o public/assets/app.css --minify",
    "build": "npm run build:server && npm run build:client && npm run build:css",
    "dev:server": "tsx watch server/src/index.ts",
    "dev:client": "esbuild frontend/src/main.ts --bundle --watch --sourcemap --target=es2020 --outfile=public/assets/app.js",
    "dev:css": "tailwindcss -i frontend/src/styles.css -o public/assets/app.css --watch",
    "start": "node dist/server/index.js"
  },
  "dependencies": {
    "@fastify/cors": "^10.0.1",
    "@fastify/static": "^8.0.4",
    "@fastify/websocket": "^11.0.2",
    "fastify": "^5.2.0"
  },
  "devDependencies": {
    "@types/node": "^22.10.0",
    "@types/qrcode": "^1.5.5",
    "@types/ws": "^8.5.13",
    "autoprefixer": "^10.4.20",
    "esbuild": "^0.24.0",
    "postcss": "^8.4.49",
    "qrcode": "^1.5.4",
    "tailwindcss": "^3.4.17",
    "tsx": "^4.19.2",
    "typescript": "^5.7.2"
  }
}
```

依赖速记：

| 依赖 | 作用 |
| --- | --- |
| `fastify` / `@fastify/cors` / `@fastify/static` / `@fastify/websocket` | HTTP 服务、跨域、静态资源、WebSocket |
| `qrcode` | 前端把加入链接画成二维码 |
| `typescript` / `tsx` / `esbuild` | 类型编译、开发时直接跑 TS、前端打包 |
| `tailwindcss` / `postcss` / `autoprefixer` | 原子化 CSS 编译 |

安装：

```bash
npm install
```

## 2. TypeScript 配置

### 2.1 通用 `tsconfig.json`

前后端共用一套严格选项，`include` 同时覆盖两端源码：

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true,
    "noUnusedLocals": false,
    "noUnusedParameters": false
  },
  "include": ["server/src", "frontend/src"]
}
```

- `strict: true`：开启空值、类型等严格检查，教程源码都按可通过严格检查的方式编写。
- `moduleResolution: "Bundler"`：前端 esbuild 打包用，允许不带扩展名的导入解析。

### 2.2 服务端专用 `tsconfig.server.json`

后端要编译成 NodeNext 模块并输出到 `dist/server`，单独继承一份配置：

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "rootDir": "server/src",
    "outDir": "dist/server",
    "types": ["node"],
    "sourceMap": true
  },
  "include": ["server/src"]
}
```

注意：后端源码里的导入带 `.js` 扩展名（例如 `./config.js`），这是 NodeNext ESM 的要求——源码写 `.ts`，编译后对应 `.js`。

## 3. Tailwind 与 PostCSS

### 3.1 `tailwind.config.js`

深色模式用 `class` 切换（由前端代码给 `<html>` 加 / 移除 `dark` 类）；`content` 扫描 HTML 与前端 TS 里出现的类名：

```js
/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./public/index.html', './frontend/src/**/*.ts'],
  theme: {
    extend: {}
  },
  plugins: []
}
```

### 3.2 `postcss.config.js`

```js
export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {}
  }
}
```

### 3.3 样式入口 `frontend/src/styles.css`

只放 Tailwind 三个指令和少量基础细节：

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

/* 基础细节：移动端点击高亮、滚动条等保持默认，不引入额外样式框架 */
html {
  -webkit-tap-highlight-color: transparent;
}
```

## 4. 构建产物与忽略规则

`.gitignore` 忽略依赖、编译产物、环境变量：

```gitignore
# Dependencies
node_modules/

# Build output
dist/
public/assets/app.js
public/assets/app.js.map
public/assets/app.css

# Environment
.env
.env.local

# Logs
*.log
npm-debug.log*

# OS / editor
.DS_Store
Thumbs.db
.idea/
.vscode/
```

## 5. 验证骨架

此时还没有业务代码，可以先确认命令能跑通：

```bash
# 类型检查（通用配置，覆盖两端源码）
npx tsc -p tsconfig.json --noEmit

# 完整构建
npm run build
```

构建成功后会生成 `dist/server/` 与 `public/assets/app.js`、`app.css`。下一步进入 [02 章 · 前后端协议与类型定义](./02-protocol-types.md)，先把消息形状定下来，再分别写后端和前端。
