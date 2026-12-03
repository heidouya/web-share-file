/**
 * WebSocket 信令 + 中继服务。
 *
 * - 信令：转发 WebRTC offer / answer / ICE candidate，帮助设备之间建立直连。
 * - 中继：P2P 直连失败时，把文件控制消息与二进制分片经后端兜底转发。
 * 服务端不落盘任何文件，转发结束即丢弃，不做长期存储。
 */
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { config } from './config.js'
import { RoomManager } from './rooms.js'
import type { ClientMessage, ServerMessage } from './types.js'

/** 一条 WS 连接对应的会话状态 */
interface Session {
  roomId: string
  peerId: string
}

function send(ws: WebSocket, message: ServerMessage): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(message))
  }
}

/** 向房间内除指定 peer 外的所有设备广播 */
function broadcast(room: Map<string, { ws: WebSocket }>, excludeId: string, message: ServerMessage): void {
  for (const [id, peer] of room) {
    if (id !== excludeId) send(peer.ws, message)
  }
}

export function registerSignaling(app: FastifyInstance, manager: RoomManager): void {
  /** 连接 -> 会话（尚未 join 时为空） */
  const sessions = new Map<WebSocket, Session>()

  app.get('/ws', { websocket: true }, (connection) => {
    // @fastify/websocket v11 直接把 WebSocket 实例作为 connection 传入
    const ws = connection
    let session: Session | null = null

    const leaveRoom = () => {
      if (!session) return
      manager.leave(session.roomId, session.peerId)
      const room = manager.getRoom(session.roomId)
      if (room) {
        broadcast(room.peers, session.peerId, { type: 'peer-left', peerId: session.peerId })
      }
      sessions.delete(ws)
      session = null
    }

    ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      // 二进制帧：中继文件分片，原样转发给目标设备（不解析、不落盘）
      if (isBinary) {
        if (!session) return
        const room = manager.getRoom(session.roomId)
        if (!room) return
        // 二进制帧的目标通过同房间内“上一条 relay 控制消息”约定，
        // v1.0 中继为一对一，转发给房间内其余唯一在线设备。
        const others = [...room.peers.values()].filter((p) => p.id !== session!.peerId)
        for (const target of others) {
          if (target.ws.readyState === target.ws.OPEN) target.ws.send(raw)
        }
        return
      }

      let msg: ClientMessage
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage
      } catch {
        send(ws, { type: 'error', message: '无效的消息格式' })
        return
      }

      switch (msg.type) {
        case 'join': {
          const result = manager.join(msg.roomId, msg.password, msg.name, ws)
          if ('error' in result) {
            send(ws, { type: 'error', message: result.error })
            return
          }
          const { peer, room } = result
          session = { roomId: room.id, peerId: peer.id }
          sessions.set(ws, session)

          send(ws, {
            type: 'joined',
            roomId: room.id,
            selfId: peer.id,
            isHost: peer.id === room.creatorId,
            peers: manager.listPeers(room.id),
            maxFileSizeBytes: config.maxFileSizeBytes,
            relayEnabled: config.relayEnabled
          })
          // 通知房间内已有设备：新设备加入
          broadcast(room.peers, peer.id, { type: 'peer-joined', peer: { id: peer.id, name: peer.name } })
          break
        }

        case 'signal': {
          if (!session) return
          const room = manager.getRoom(session.roomId)
          const target = room?.peers.get(msg.to)
          manager.touch(session.roomId)
          if (target) {
            send(target.ws, { type: 'signal', from: session.peerId, payload: msg.payload })
          }
          break
        }

        case 'relay': {
          if (!session) return
          if (!config.relayEnabled) {
            send(ws, { type: 'error', message: '服务端未开启中继兜底' })
            return
          }
          // 服务端侧校验文件大小上限，防止超大文件拖垮中继内存
          if (msg.payload.meta && msg.payload.meta.size > config.maxFileSizeBytes) {
            send(ws, { type: 'error', message: '文件超过大小上限' })
            return
          }
          const room = manager.getRoom(session.roomId)
          const target = room?.peers.get(msg.to)
          manager.touch(session.roomId)
          if (target) {
            send(target.ws, { type: 'relay', from: session.peerId, payload: msg.payload })
          }
          break
        }

        case 'leave': {
          leaveRoom()
          break
        }
      }
    })

    ws.on('close', leaveRoom)
    ws.on('error', leaveRoom)
  })
}
