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
