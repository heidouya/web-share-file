/**
 * 信令 WebSocket 客户端：负责与后端建立连接、收发信令 / 中继控制消息，
 * 以及在中继兜底时转发二进制分片。
 */
import type { ClientMessage, ServerMessage } from './types.js'

export interface SignalingHandlers {
  onMessage: (msg: ServerMessage) => void
  onBinary: (data: ArrayBuffer) => void
  onOpen: () => void
  onClose: () => void
}

export class SignalingClient {
  private ws: WebSocket | null = null

  constructor(private readonly handlers: SignalingHandlers) {}

  /** 建立 WebSocket 连接，自动匹配当前页面协议（http/ws，https/wss） */
  connect(): void {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const url = `${proto}://${location.host}/ws`
    this.ws = new WebSocket(url)
    this.ws.binaryType = 'arraybuffer'

    this.ws.onopen = () => this.handlers.onOpen()
    this.ws.onclose = () => this.handlers.onClose()
    this.ws.onerror = () => this.ws?.close()
    this.ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          this.handlers.onMessage(JSON.parse(event.data) as ServerMessage)
        } catch {
          /* 忽略无法解析的消息 */
        }
      } else if (event.data instanceof ArrayBuffer) {
        // 中继兜底的二进制分片
        this.handlers.onBinary(event.data)
      }
    }
  }

  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg))
    }
  }

  /** 中继兜底时发送二进制分片 */
  sendBinary(data: ArrayBuffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(data)
    }
  }

  /** 直接获取底层 WS，便于传输层监听二进制帧 */
  get socket(): WebSocket | null {
    return this.ws
  }

  close(): void {
    this.ws?.close()
    this.ws = null
  }
}
