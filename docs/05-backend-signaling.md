# 05 · WebSocket 信令与中继转发

## 目标

实现 `server/src/signaling.ts`：挂载 `/ws` 路由，维护每条 WebSocket 连接对应的房间会话，处理 `join / signal / relay / leave` 四类客户端消息，完成信令转发、设备进出广播、中继控制消息转发，以及二进制分片的原样转发。服务端不解析、不落盘文件内容。

## 会话状态

一条 WebSocket 连接在 `join` 之前还不属于任何房间，因此用 `sessions` 把连接映射到 `{ roomId, peerId }`：

```ts
/** 一条 WS 连接对应的会话状态 */
interface Session {
  roomId: string
  peerId: string
}
```

## 完整源码 `server/src/signaling.ts`

```ts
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
```

## 两类消息的分流

`ws.on('message')` 的第二个参数 `isBinary` 区分帧类型：

- **二进制帧**：中继文件分片，不做 JSON 解析，`raw` 原样 `send` 给目标。
- **文本帧**：`JSON.parse` 成 `ClientMessage`，按 `type` 进 `switch`。解析失败回一条 `error`，不中断连接。

## 逐消息处理

### `join`：加入房间

1. 调 `manager.join`，失败（房间不存在 / 密码错误）直接回 `error`。
2. 成功后建立 `session` 并记入 `sessions`。
3. 回发 `joined`：带上自己的 `selfId`、`isHost`、当前设备列表、大小上限、中继开关。
4. 向房间内除自己外的设备广播 `peer-joined`，让已有成员知道有新人进来（前端据此发起 WebRTC 连接，见 [08 章](./08-frontend-webrtc.md)）。

### `signal`：WebRTC 信令转发

按 `msg.to` 在房间里找到目标设备，把信令原样转发，并附上 `from`。同时 `touch` 刷新房间活跃时间。后端不理解 SDP / ICE 内容，只做中转。

### `relay`：中继控制消息

两道服务端校验：

- 中继未开启（`relayEnabled === false`）：回 `error`；
- 携带的文件元信息超过大小上限：回 `error`，防止超大文件拖垮中继内存。

校验通过后按 `to` 转发给目标设备，附 `from`。

### `leave`：主动离开

调 `leaveRoom` 清理会话并广播 `peer-left`。

## 连接断开的兜底清理

`close` 和 `error` 事件都绑定 `leaveRoom`：无论用户主动关闭页面、网络中断还是连接出错，都会把设备从房间移除并通知其他人。`leaveRoom` 里先判 `session`，重复触发也不会出错。

## 二进制分片的归属约定（重要）

二进制帧不携带目标 ID（WebSocket 二进制帧里塞 JSON 头会增加开销）。v1.0 中继为一对一，约定：发送方先发一条 `relay` 控制消息建立「当前活动会话」，随后的二进制分片转发给房间内其余在线设备。接收端归属逻辑在 [09 章](./09-frontend-transfer.md) 展开。

> 这种一对一约定在多人同时中继时比较朴素，属于 v1.0 的简化；扩展到多人并发中继时，需要在二进制帧前增加会话标识。

## 小结

后端信令层只做三件事：维护会话、按规则转发信令 / 中继消息、设备进出广播。下一章把这些装配进 Fastify 应用并提供 HTTP 路由 → [06 章 · Fastify 入口装配](./06-backend-entry.md)。
