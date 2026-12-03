# 06 · Fastify 入口装配

## 目标

实现 `server/src/index.ts`：创建 Fastify 应用，注册 CORS、WebSocket、静态资源插件，提供健康检查、运行配置下发、创建房间三个 HTTP 路由，挂上信令 / 中继路由，并启动房间超时回收器。这是后端进程的入口文件。

## 完整源码 `server/src/index.ts`

```ts
/**
 * 应用入口：装配 Fastify、CORS、WebSocket 信令、静态资源与房间管理。
 * 第一版无数据库：房间与连接状态全部存内存，重启即清空。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fastify, { type FastifyInstance } from 'fastify'
import cors from '@fastify/cors'
import websocket from '@fastify/websocket'
import fastifyStatic from '@fastify/static'
import { config } from './config.js'
import { RoomManager } from './rooms.js'
import { registerSignaling } from './signaling.js'

const app: FastifyInstance = fastify({ logger: true })
const manager = new RoomManager()

async function build(): Promise<FastifyInstance> {
  // CORS：未配置来源时关闭跨域，避免无限制跨域访问；公网部署需显式填写域名
  await app.register(cors, {
    origin: config.corsOrigin ? config.corsOrigin.split(',').map((s) => s.trim()) : false
  })

  await app.register(websocket)

  // 前端静态资源（编译产物位于 public/）
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public')
  await app.register(fastifyStatic, { root, prefix: '/' })

  // 健康检查
  app.get('/api/health', async () => ({ ok: true }))

  // 向前端下发只读运行配置（TURN、大小上限、是否开启中继）
  app.get('/api/config', async () => ({
    turn: config.turn,
    maxFileSizeBytes: config.maxFileSizeBytes,
    relayEnabled: config.relayEnabled
  }))

  // 创建一个临时房间；可选密码
  app.post<{ Body: { password?: string } }>('/api/room', async (request, reply) => {
    const password = request.body?.password?.trim()
    if (password && password.length > 64) {
      reply.code(400)
      return { error: '密码过长（最多 64 位）' }
    }
    const room = manager.createRoom(password || undefined)
    return { roomId: room.id }
  })

  // 注册 WebSocket 信令 / 中继
  registerSignaling(app, manager)

  // 定时回收超时房间
  const reaper = manager.startReaper()
  app.addHook('onClose', async () => clearInterval(reaper))

  return app
}

build()
  .then((a) => a.listen({ port: config.port, host: config.host }))
  .then(() => {
    app.log.info(`web-share-file 已启动：http://${config.host}:${config.port}`)
  })
  .catch((err) => {
    app.log.error(err)
    process.exit(1)
  })
```

## 插件装配顺序

### CORS

```ts
await app.register(cors, {
  origin: config.corsOrigin ? config.corsOrigin.split(',').map((s) => s.trim()) : false
})
```

- `CORS_ORIGIN` 留空 → `origin: false`，关闭跨域，只允许同源访问；
- 配置了来源 → 按逗号拆成白名单数组。

公网部署时前端页面和接口同源（同一域名），通常不需要放开跨域；只有前后端分域部署时才需要填写来源。

### WebSocket

```ts
await app.register(websocket)
```

注册 `@fastify/websocket` 后，才能在 [05 章](./05-backend-signaling.md) 用 `app.get('/ws', { websocket: true }, ...)` 挂载 WS 路由。

### 静态资源

```ts
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public')
await app.register(fastifyStatic, { root, prefix: '/' })
```

编译后的 `index.html`、`assets/app.js`、`assets/app.css` 都在 `public/`，由静态插件直接对外提供。

> 路径说明：编译后 `dist/server/index.js` 位于 `dist/server/`，`../../public` 回到项目根下的 `public/`。用 `fileURLToPath(import.meta.url)` 兼容 ESM 的 `__dirname` 缺失问题。

## HTTP 路由

### `GET /api/health`

健康检查，返回 `{ ok: true }`，用于部署探活。

### `GET /api/config`

向前端下发只读运行配置：TURN 凭据、单文件大小上限、中继开关。前端启动时先拉这份配置（见 [11 章](./11-frontend-main.md)），再决定选文件预检阈值和通道策略。

### `POST /api/room`

创建临时房间，可选密码：

- 读取并裁剪 `password`；
- 密码超过 64 位返回 400；
- 调 `manager.createRoom`，返回 `{ roomId }`。

注意：这里只创建房间、返回 ID，真正加入房间、建立 WebSocket 是前端拿到 ID 之后的动作。

## 回收器与生命周期

```ts
const reaper = manager.startReaper()
app.addHook('onClose', async () => clearInterval(reaper))
```

- `startReaper()` 返回 `setInterval` 句柄；
- 应用关闭时通过 `onClose` 钩子清除定时器，避免进程退出后定时器悬空。

## 启动与错误处理

```ts
build()
  .then((a) => a.listen({ port: config.port, host: config.host }))
  .then(() => app.log.info(...))
  .catch((err) => {
    app.log.error(err)
    process.exit(1)
  })
```

`build()` 完成插件装配后再 `listen`；启动失败（端口被占、配置错误等）记录错误日志并以非零码退出，方便进程守护工具（systemd / pm2 / Docker）感知失败。

## 后端小结

到这里后端三层就齐了：

1. [03 章](./03-backend-config.md) 配置读取；
2. [04 章](./04-backend-rooms.md) 内存房间状态；
3. [05 章](./05-backend-signaling.md) 信令与中继转发；
4. 本章入口装配与 HTTP 路由。

下一部分转入前端，先实现 WebSocket 客户端 → [07 章 · 前端 WebSocket 客户端](./07-frontend-signaling.md)。
