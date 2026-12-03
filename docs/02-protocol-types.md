# 02 · 前后端协议与类型定义

## 目标

在写任何业务逻辑前，先把「浏览器 ↔ 后端」之间传输的消息形状、以及前端本地维护的传输记录状态用 TypeScript 类型固定下来。后端和前端各有一份 `types.ts`，描述同一套协议，避免两边对字段名各写各的。

## 1. 为什么先定协议

这个项目里流动的数据分两类：

1. **WebSocket 消息**：客户端发往后端、后端转发给客户端的信令与中继消息，是 JSON 文本帧（二进制分片除外，见 [09 章](./09-frontend-transfer.md)）。
2. **前端本地状态**：设备列表、每条文件传输的进度与状态，只存在浏览器内存里，不经过后端。

类型定义同时服务这两类：协议类型保证两端消息对齐，记录类型驱动 UI 渲染。

## 2. 后端协议类型 `server/src/types.ts`

完整源码：

```ts
/**
 * 信令协议类型定义（服务端 / 前端共用同一套消息形状）。
 * 通道：浏览器 <-> 后端 WebSocket。
 * 实际文件数据优先走 WebRTC 数据通道，仅在直连失败时通过本通道中继。
 */

/** 房间内一个已连接设备的公开信息 */
export interface PeerInfo {
  /** 设备在当前房间内的唯一标识（服务端分配） */
  id: string
  /** 设备展示名（如 “Chrome · Windows”） */
  name: string
}

/** WebRTC 信令载荷：offer / answer / ICE candidate */
export interface SignalPayload {
  kind: 'offer' | 'answer' | 'ice'
  data: unknown
}

/** 客户端 -> 服务端 的消息 */
export type ClientMessage =
  | { type: 'join'; roomId: string; password?: string; name: string }
  | { type: 'signal'; to: string; payload: SignalPayload }
  | { type: 'relay'; to: string; payload: RelayPayload }
  | { type: 'leave' }

/** 中继载荷：P2P 直连不可用时，文件元信息 / 控制消息经后端转发 */
export interface RelayPayload {
  /** 传输会话标识 */
  transferId: string
  /** 元信息（文件名、大小、类型等） */
  meta?: RelayMeta
  /** 控制事件 */
  event?: 'start' | 'done' | 'abort'
  /** 二进制分片经 WebSocket 二进制帧单独传输，此处仅放文本控制 */
  chunkIndex?: number
}

export interface RelayMeta {
  name: string
  size: number
  mimeType: string
}

/** 服务端 -> 客户端 的消息 */
export type ServerMessage =
  | { type: 'joined'; roomId: string; selfId: string; isHost: boolean; peers: PeerInfo[]; maxFileSizeBytes: number; relayEnabled: boolean }
  | { type: 'peer-joined'; peer: PeerInfo }
  | { type: 'peer-left'; peerId: string }
  | { type: 'signal'; from: string; payload: SignalPayload }
  | { type: 'relay'; from: string; payload: RelayPayload }
  | { type: 'error'; message: string }
```

### 消息逐一说明

**客户端 → 服务端（`ClientMessage`）**

| `type` | 字段 | 含义 |
| --- | --- | --- |
| `join` | `roomId`、`password?`、`name` | 申请加入房间；`name` 是 UA 生成的设备展示名 |
| `signal` | `to`、`payload` | 转发 WebRTC 信令给 `to` 设备；`payload.kind` 为 `offer / answer / ice` |
| `relay` | `to`、`payload` | 中继兜底的控制消息（元信息 / 完成 / 中止） |
| `leave` | — | 主动离开房间 |

**服务端 → 客户端（`ServerMessage`）**

| `type` | 字段 | 含义 |
| --- | --- | --- |
| `joined` | `roomId`、`selfId`、`isHost`、`peers`、`maxFileSizeBytes`、`relayEnabled` | 加入成功回执：自己的 ID、是否房主、当前设备列表、运行配置 |
| `peer-joined` | `peer` | 通知房内已有设备：有新设备加入 |
| `peer-left` | `peerId` | 通知房内设备：某设备离开 |
| `signal` | `from`、`payload` | 收到对端发来的 WebRTC 信令 |
| `relay` | `from`、`payload` | 收到对端经中继转发的控制消息 |
| `error` | `message` | 错误提示文案 |

**几个关键约定**

- `isHost`：首个加入房间的设备是房主，仅房主展示邀请二维码（见 [10 章](./10-frontend-ui.md)）。
- `RelayPayload.event`：`start` 携带文件元信息（对应一条传输开始），`done` 表示收齐，`abort` 表示中止。真正的二进制分片不走这个 JSON 载荷，而是单独的 WebSocket 二进制帧。
- `maxFileSizeBytes`、`relayEnabled` 在 `joined` 时下发，前端据此做选文件预检与通道选择。

## 3. 前端类型 `frontend/src/types.ts`

前端复用同一套协议消息，另外补充本地连接状态与传输记录类型：

```ts
/** 前端信令协议类型（与 server/src/types.ts 保持一致） */

export interface PeerInfo {
  id: string
  name: string
}

/** 设备到本机的连接状态，用于在设备列表内展示，避免靠弹窗提示 */
export type PeerConnectionStatus = 'connecting' | 'webrtc' | 'relay'

export interface SignalPayload {
  kind: 'offer' | 'answer' | 'ice'
  data: unknown
}

export interface RelayMeta {
  name: string
  size: number
  mimeType: string
}

export type ClientMessage =
  | { type: 'join'; roomId: string; password?: string; name: string }
  | { type: 'signal'; to: string; payload: SignalPayload }
  | { type: 'relay'; to: string; payload: RelayPayload }
  | { type: 'leave' }

export interface RelayPayload {
  transferId: string
  meta?: RelayMeta
  event?: 'start' | 'done' | 'abort'
  chunkIndex?: number
}

export type ServerMessage =
  | { type: 'joined'; roomId: string; selfId: string; isHost: boolean; peers: PeerInfo[]; maxFileSizeBytes: number; relayEnabled: boolean }
  | { type: 'peer-joined'; peer: PeerInfo }
  | { type: 'peer-left'; peerId: string }
  | { type: 'signal'; from: string; payload: SignalPayload }
  | { type: 'relay'; from: string; payload: RelayPayload }
  | { type: 'error'; message: string }

/** 运行配置（来自 /api/config） */
export interface ClientConfig {
  turn: { urls: string[]; username: string; credential: string }
  maxFileSizeBytes: number
  relayEnabled: boolean
}

/** 一条传输记录的状态 */
export interface TransferRecord {
  transferId: string
  peerId: string
  direction: 'send' | 'receive'
  name: string
  size: number
  mimeType: string
  /** 已传输字节 */
  loaded: number
  /**
   * waiting 等待中 / transferring 传输中
   * done 发送方已发完 / received 接收方已收齐待保存 / saved 接收方已触发保存
   * error 失败 / aborted 已中止或丢弃
   */
  status: 'waiting' | 'transferring' | 'done' | 'received' | 'saved' | 'error' | 'aborted'
  /** 使用的通道：webrtc 直连或 websocket 中继 */
  channel: 'webrtc' | 'relay'
  error?: string
}
```

### 连接状态 `PeerConnectionStatus`

| 值 | 含义 | 列表徽标 |
| --- | --- | --- |
| `connecting` | 刚加入，WebRTC 通道还在协商 | 灰色圆点 · 连接中 |
| `webrtc` | 已建立 P2P 直连 | 绿色圆点 · P2P 直连 |
| `relay` | 直连不可用，后续走中继兜底 | 橙色圆点 · 中继 |

### 传输记录状态机 `TransferRecord.status`

| 状态 | 出现方向 | 含义 | UI 文案 |
| --- | --- | --- | --- |
| `waiting` | 发送 | 已建记录，等待进入发送循环 | 等待中 |
| `transferring` | 双向 | 分片传输中，`loaded` 持续增长 | 已收 / 已发字节 |
| `done` | 发送 | 发送方已把全部分片发完 | 已发送 |
| `received` | 接收 | 接收方已收齐分片，在内存合并成 Blob，等用户选择 | 待保存 |
| `saved` | 接收 | 用户点了「保存」，已触发浏览器下载 | 已保存 |
| `error` | 双向 | 失败（超限、无可用通道等） | 失败：原因 |
| `aborted` | 双向 | 已取消 / 已丢弃 / 对端中止 | 已中止 / 已取消 / 已丢弃 |

> 关键设计：接收方收齐后**不自动下载**，停在 `received` 等待显式「保存 / 丢弃」。原因和取舍见 [09 章](./09-frontend-transfer.md) 与 [15 章](./15-pitfalls.md)。

## 4. 小结

- 协议类型用联合类型 `ClientMessage` / `ServerMessage` 按 `type` 区分消息，后端转发时只做透传，不解析文件内容。
- `TransferRecord` 是前端本地模型，驱动进度条、状态文案和操作按钮。
- 下一章从后端开始：先看运行配置如何从环境变量读取 → [03 章 · 运行配置与环境变量](./03-backend-config.md)。
