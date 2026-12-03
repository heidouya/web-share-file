/**
 * 运行配置：全部来自环境变量，方便 Docker / 反向代理部署时覆盖。
 * 第一版不使用数据库，所有状态仅存内存，服务重启后清空。
 */

function readInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function readBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]
  if (raw === undefined) return fallback
  return raw.trim().toLowerCase() === 'true' || raw.trim() === '1'
}

function readString(name: string): string {
  return (process.env[name] ?? '').trim()
}

/** TURN 服务器凭据（外部自建/公共 TURN，本项目不内置 TURN） */
export interface TurnConfig {
  urls: string[]
  username: string
  credential: string
}

export const config = {
  /** HTTP / WebSocket 监听端口 */
  port: readInt('PORT', 3000),
  /** 监听地址，容器内通常为 0.0.0.0 */
  host: readString('HOST') || '0.0.0.0',

  /** 房间空闲超时时间（分钟），超时自动销毁 */
  roomTtlMinutes: readInt('ROOM_TTL_MINUTES', 30),
  /** 随机房间 ID 长度 */
  roomIdLength: readInt('ROOM_ID_LENGTH', 10),

  /** 是否允许后端 WebSocket 中继兜底 */
  relayEnabled: readBool('RELAY_ENABLED', true),
  /** 单文件大小上限（字节） */
  maxFileSizeBytes: readInt('MAX_FILE_SIZE_MB', 500) * 1024 * 1024,

  /** 跨域允许来源；留空表示不允许跨域（仅同源），公网部署请填写具体域名 */
  corsOrigin: readString('CORS_ORIGIN'),

  /** TURN 配置，供前端生成 RTCPeerConnection 的 iceServers */
  turn: {
    urls: readString('TURN_URL')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    username: readString('TURN_USERNAME'),
    credential: readString('TURN_CREDENTIAL')
  } satisfies TurnConfig
}

export type AppConfig = typeof config
