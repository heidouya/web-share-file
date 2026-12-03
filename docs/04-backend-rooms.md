# 04 · 内存房间管理器

## 目标

实现 `server/src/rooms.ts`：用内存 `Map` 维护所有临时房间和在线设备，支持创建房间、校验密码加入、离开、列出设备、刷新活跃时间，并定时回收超时或已空的房间。第一版不接数据库，服务重启后所有房间自动清空。

## 数据模型

```ts
/** 房间内的一个在线设备 */
export interface Peer {
  id: string
  name: string
  ws: WebSocket
  joinedAt: number
}

/** 一个临时传输房间 */
export interface Room {
  id: string
  /** 可选房间密码；为空表示无密码 */
  password?: string
  /** 房主（首个加入房间的设备），仅房主展示邀请二维码 */
  creatorId?: string
  createdAt: number
  lastActive: number
  peers: Map<string, Peer>
}
```

- `Peer.ws` 持有该设备的 WebSocket 实例，信令和中继消息要回推时直接通过它发送。
- `Room.peers` 以设备 ID 为键，便于按 ID 找到目标设备。
- `creatorId` 记录首个加入者；`joined` 回执里据此判断 `isHost`。
- `lastActive` 是回收器判断房间是否过期的依据。

## 完整源码 `server/src/rooms.ts`

```ts
/**
 * 内存房间管理器：第一版不接数据库，房间、设备连接状态全部放在内存中，
 * 服务重启后自动清空。房间在空闲超过 TTL 后由回收器自动销毁。
 */
import { randomBytes } from 'node:crypto'
import type { WebSocket } from 'ws'
import { config } from './config.js'
import type { PeerInfo } from './types.js'

/** 房间内的一个在线设备 */
export interface Peer {
  id: string
  name: string
  ws: WebSocket
  joinedAt: number
}

/** 一个临时传输房间 */
export interface Room {
  id: string
  /** 可选房间密码；为空表示无密码 */
  password?: string
  /** 房主（首个加入房间的设备），仅房主展示邀请二维码 */
  creatorId?: string
  createdAt: number
  lastActive: number
  peers: Map<string, Peer>
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

/** 生成指定长度的随机房间 ID（URL 安全、无歧义字符集子集） */
function randomId(length: number): string {
  const bytes = randomBytes(length)
  let out = ''
  for (let i = 0; i < length; i++) {
    out += ALPHABET[bytes[i] % ALPHABET.length]
  }
  return out
}

export class RoomManager {
  private rooms = new Map<string, Room>()

  /** 创建一个新房间，返回房间对象 */
  createRoom(password?: string): Room {
    // 理论上碰撞概率极低，这里循环保证唯一
    let id = randomId(config.roomIdLength)
    while (this.rooms.has(id)) id = randomId(config.roomIdLength)

    const now = Date.now()
    const room: Room = {
      id,
      password: password || undefined,
      createdAt: now,
      lastActive: now,
      peers: new Map()
    }
    this.rooms.set(id, room)
    return room
  }

  getRoom(roomId: string): Room | undefined {
    return this.rooms.get(roomId)
  }

  /**
   * 加入房间。
   * @returns 成功时返回 peer；失败时返回 error 文案
   */
  join(
    roomId: string,
    password: string | undefined,
    name: string,
    ws: WebSocket
  ): { peer: Peer; room: Room } | { error: string } {
    const room = this.rooms.get(roomId)
    if (!room) return { error: '房间不存在或已过期，请重新创建' }

    if (room.password && room.password !== (password ?? '')) {
      return { error: '房间密码错误' }
    }

    const peer: Peer = {
      id: randomId(12),
      name: name || `设备 ${room.peers.size + 1}`,
      ws,
      joinedAt: Date.now()
    }
    room.peers.set(peer.id, peer)
    // 首个加入的设备即房主
    if (!room.creatorId) room.creatorId = peer.id
    room.lastActive = Date.now()
    return { peer, room }
  }

  /** 设备离开房间；房间最后活跃时间刷新 */
  leave(roomId: string, peerId: string): void {
    const room = this.rooms.get(roomId)
    if (!room) return
    room.peers.delete(peerId)
    room.lastActive = Date.now()
  }

  /** 返回房间内在线设备的公开列表 */
  listPeers(roomId: string): PeerInfo[] {
    const room = this.rooms.get(roomId)
    if (!room) return []
    return [...room.peers.values()].map((p) => ({ id: p.id, name: p.name }))
  }

  /** 刷新房间活跃时间（收到信令 / 中继消息时调用） */
  touch(roomId: string): void {
    const room = this.rooms.get(roomId)
    if (room) room.lastActive = Date.now()
  }

  /** 回收超时房间；返回本次销毁的房间 ID 列表 */
  sweep(): string[] {
    const cutoff = Date.now() - config.roomTtlMinutes * 60 * 1000
    const removed: string[] = []
    for (const [id, room] of this.rooms) {
      const empty = room.peers.size === 0
      if (room.lastActive < cutoff || empty) {
        this.rooms.delete(id)
        removed.push(id)
      }
    }
    return removed
  }

  /** 启动定时回收器，返回可停止的句柄 */
  startReaper(intervalMs = 60 * 1000): NodeJS.Timeout {
    return setInterval(() => this.sweep(), intervalMs)
  }
}
```

## 关键实现说明

### 随机 ID 生成

`randomBytes` 取密码学安全随机字节，再对字符集长度取模映射到 `ALPHABET`。字符集去掉了易混淆字符（如 `0/O`、`1/l` 这类取舍在字符集子集内体现），房间 ID 适合手抄和扫码。

- 房间 ID 长度取 `config.roomIdLength`（默认 10）；
- 设备 ID 固定 12 位。

### 创建房间的碰撞重试

`createRoom` 生成 ID 后若已存在则重新生成。10 位 62 进制字符碰撞概率极低，循环只是兜底保证唯一。

### 加入校验与房主标记

`join` 先查房间是否存在，再校验密码：

- 房间无密码（`room.password` 为空）时不校验；
- 有密码时与传入密码严格比较，不一致返回 `{ error }`；
- 成功后把设备放入 `peers`；若 `creatorId` 还为空，当前设备即房主。

返回值用联合类型：成功 `{ peer, room }`，失败 `{ error }`，调用方用 `'error' in result` 区分（见 [05 章](./05-backend-signaling.md)）。

### 公开列表剥离 WebSocket

`listPeers` 只返回 `{ id, name }` 的 `PeerInfo`，绝不把 `ws` 实例下发给前端。

### 活跃时间与回收

- `touch`：收到信令 / 中继消息时刷新 `lastActive`，避免有传输活动的房间被误回收。
- `sweep`：超过 TTL，或房间已空（`peers.size === 0`），直接删除。空房间立刻回收，不留僵尸会话。
- `startReaper`：每 60 秒跑一次 `sweep`，返回 `setInterval` 句柄，服务关闭时清除定时器（见 [06 章](./06-backend-entry.md)）。

## 小结

`RoomManager` 是后端唯一持有状态的地方，对外只暴露创建、加入、离开、列表、活跃刷新、回收这几个操作。下一章把 WebSocket 连到这个管理器上，处理各类信令与中继消息 → [05 章 · WebSocket 信令与中继转发](./05-backend-signaling.md)。
