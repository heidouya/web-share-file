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
