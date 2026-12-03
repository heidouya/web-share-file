# 03 · 运行配置与环境变量

## 目标

后端不写死任何可调参数，全部从环境变量读取，方便 Docker、反向代理部署时覆盖。本章实现 `server/src/config.ts`：端口、监听地址、房间 TTL、房间 ID 长度、中继开关、单文件大小上限、CORS 来源、TURN 凭据，并对非法值做兜底。

## 完整源码 `server/src/config.ts`

```ts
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
```

## 读取工具函数

### `readInt`：整数兜底

环境变量永远是字符串，转成整数后必须校验「是有限数字且大于 0」，否则回退默认值。这样配错（例如 `PORT=abc`）不会让服务崩在启动阶段。

### `readBool`：布尔解析

只把 `true`、`1` 视为真，其余（含未设置）按默认值处理。避免 `"false"` 被当成非空字符串而误判为真。

### `readString`：去空白字符串

统一 `trim()`，空串转成空字符串，方便后续按「留空 = 未配置」判断。

## 配置项对照

| 配置键 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `port` | `PORT` | `3000` | HTTP / WebSocket 监听端口 |
| `host` | `HOST` | `0.0.0.0` | 监听地址；容器内保持 `0.0.0.0` 才能被外部访问 |
| `roomTtlMinutes` | `ROOM_TTL_MINUTES` | `30` | 房间空闲超时（分钟），超时由回收器销毁（见 [04 章](./04-backend-rooms.md)） |
| `roomIdLength` | `ROOM_ID_LENGTH` | `10` | 随机房间 ID 长度 |
| `relayEnabled` | `RELAY_ENABLED` | `true` | 是否允许后端中继兜底；关闭后直连不可用即传输失败 |
| `maxFileSizeBytes` | `MAX_FILE_SIZE_MB` | `500` | 读取单位是 MB，再乘 `1024*1024` 换算成字节 |
| `corsOrigin` | `CORS_ORIGIN` | 空 | 允许的跨域来源，逗号分隔；留空关闭跨域 |
| `turn.urls` | `TURN_URL` | 空 | 多个 TURN 地址用逗号分隔，拆成数组 |
| `turn.username` / `turn.credential` | `TURN_USERNAME` / `TURN_CREDENTIAL` | 空 | TURN 鉴权凭据 |

## 两个容易忽略的点

**大小上限存字节**：对外配置用 MB（更直观），内部统一用字节，和 `File.size`、分片累计字节直接比较，避免每次传输时反复换算。

**TURN 是可选增强**：纯局域网直连通常不需要 TURN；跨运营商、严格 NAT 环境下，配置可用的外部 TURN 能提高直连成功率。本项目**不内置 TURN 服务器**，只读取你填写的外部配置。前端在 [11 章](./11-frontend-main.md) 用这份配置组装 `iceServers`。

## 对应样例环境变量

`.env.example`：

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

下一章实现真正持有房间状态的内存管理器 → [04 章 · 内存房间管理器](./04-backend-rooms.md)。
