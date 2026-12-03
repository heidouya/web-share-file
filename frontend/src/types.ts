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
