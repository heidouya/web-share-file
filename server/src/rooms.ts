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
