# 13 · Docker 与 docker-compose 部署

## 目标

把应用打包成可自托管的容器镜像：多阶段构建先编译服务端 / 前端 / 样式，运行阶段只保留生产依赖和编译产物；用 `docker-compose.yml` 编排端口映射、环境变量和重启策略。

## 多阶段 `Dockerfile`

```dockerfile
# ---- 构建阶段：安装全部依赖并编译服务端 / 前端 ----
FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
# 编译服务端 TS、打包前端 TS 与 Tailwind CSS
RUN npm run build

# ---- 运行阶段：仅保留生产依赖与编译产物 ----
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public

EXPOSE 3000
# 端口 / TTL / 中继 / TURN 等均通过环境变量覆盖
CMD ["node", "dist/server/index.js"]
```

### 阶段划分

**构建阶段 `builder`**

1. 先复制 `package*.json` 再 `npm ci`，充分利用 Docker 层缓存：依赖没变时重装层不失效。
2. 复制全部源码，执行 `npm run build`：编译服务端 TS 到 `dist/`、esbuild 打包前端、Tailwind 编译样式。

**运行阶段 `runtime`**

1. 只复制 `package*.json`，`npm ci --omit=dev` 装生产依赖，剔除 typescript、esbuild、tailwind、tsx 等开发依赖，减小镜像体积。
2. 从构建阶段拷贝 `dist/`（服务端产物）和 `public/`（前端静态资源）。
3. `EXPOSE 3000` 声明端口，`CMD` 直接运行编译后的入口。

> 运行阶段不需要源码和开发工具，镜像更薄、攻击面更小。

## `docker-compose.yml`

```yaml
services:
  web-share-file:
    build: .
    container_name: web-share-file
    ports:
      # 左侧可按需改为宿主端口，例如 8080:3000
      - "3000:3000"
    # 复制 .env.example 为 .env 后按需修改；文件不存在时使用镜像内默认值
    env_file:
      - path: .env
        required: false
    restart: unless-stopped
```

- `build: .`：用当前目录的 Dockerfile 构建。
- `ports`：宿主 `3000` → 容器 `3000`；左侧可改成别的宿主端口。
- `env_file`：读取项目根的 `.env`；`required: false` 表示文件不存在也能启动，此时用代码内默认值。
- `restart: unless-stopped`：崩溃或宿主机重启后自动拉起，除非手动停止。

## 环境变量 `.env.example`

```bash
# ====== 服务基础配置 ======
PORT=3000
HOST=0.0.0.0

# ====== 房间（会话）配置 ======
ROOM_TTL_MINUTES=30
ROOM_ID_LENGTH=10

# ====== 传输兜底配置 ======
RELAY_ENABLED=true
MAX_FILE_SIZE_MB=500

# ====== TURN 服务（外部自建/公共 TURN，本项目不内置 TURN）======
TURN_URL=
TURN_USERNAME=
TURN_CREDENTIAL=

# ====== 跨域配置 ======
CORS_ORIGIN=
```

部署前复制一份并按需修改：

```bash
cp .env.example .env
```

## 常用命令

```bash
# 构建并后台启动
docker compose up -d --build

# 查看实时日志
docker compose logs -f

# 停止 / 移除容器
docker compose down

# 重新构建（源码改动后）
docker compose up -d --build
```

## 备选：裸机 / 源码部署

不用容器时，在服务器上：

```bash
npm ci
npm run build
npm start
```

建议用 `systemd`、`pm2` 等进程守护工具托管 `node dist/server/index.js`，并在前面挂反向代理提供 HTTPS（见 [14 章](./14-deploy-reverse-proxy.md)）。

## 部署注意事项

- **公网务必 HTTPS**：非安全上下文下浏览器会限制 WebRTC、`crypto.randomUUID`、文件等能力（见 [15 章](./15-pitfalls.md)）。
- **中继消耗带宽**：开启中继时文件分片经过服务器，大文件场景会占用带宽和瞬时内存；敏感文件建议只在可信局域网使用。
- **内存即状态**：房间和连接都在内存，容器重启后所有会话清空，不做持久化。

## 小结

本章给出了容器化自托管的完整配置。下一章处理上线必经的反向代理、HTTPS 与 WebSocket 转发 → [14 章 · 反向代理 HTTPS 与 WebSocket](./14-deploy-reverse-proxy.md)。
