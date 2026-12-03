# 07 · 前端 WebSocket 客户端

## 目标

实现 `frontend/src/signaling.ts`：封装与后端 `/ws` 的连接，负责打开连接、把收到的消息按文本（JSON 信令 / 中继控制）和二进制（中继分片）分流给上层，以及发送文本消息和二进制分片。上层（传输管理、入口编排）只通过回调拿到结果，不直接接触 `WebSocket` 实例。

## 完整源码 `frontend/src/signaling.ts`

```ts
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
```

## 连接建立

### 协议与地址匹配

```ts
const proto = location.protocol === 'https:' ? 'wss' : 'ws'
const url = `${proto}://${location.host}/ws`
```

- 页面是 `https:` → 用加密的 `wss://`；否则用 `ws://`。混用（HTTPS 页面连 `ws://`）会被浏览器拦截，所以必须跟随页面协议。
- 直接用 `location.host`（含端口），不手写主机，部署在不同域名 / 端口下都能对上。

### 二进制类型

```ts
this.ws.binaryType = 'arraybuffer'
```

默认二进制帧是 `Blob`，这里改成 `ArrayBuffer`，和传输层按字节累计、合并 Blob 的处理方式一致（见 [09 章](./09-frontend-transfer.md)）。

## 消息分流

`onmessage` 里按 `event.data` 类型分发：

- **字符串**：`JSON.parse` 成 `ServerMessage` 交给 `onMessage`；解析失败静默忽略，避免一条坏消息打断整个会话。
- **`ArrayBuffer`**：中继二进制分片，交给 `onBinary`。

回调集中在 `SignalingHandlers` 注入，方便上层替换与测试：

| 回调 | 触发时机 |
| --- | --- |
| `onOpen` | WebSocket 打开，可发送 `join` |
| `onMessage` | 收到一条 JSON 服务端消息 |
| `onBinary` | 收到中继二进制分片 |
| `onClose` | 连接关闭 |

## 发送与关闭

- `send(msg)`：仅在 `readyState === OPEN` 时发送 JSON；连接没就绪时静默丢弃，避免抛错。
- `sendBinary(data)`：中继通道发送分片，同样先判 OPEN。
- `close()`：关闭连接并把引用置空，便于重新建连。
- `socket` getter：暴露底层实例，供需要直接访问的场景使用；当前上层主要走封装方法。

## 与后端的对应关系

- 前端 `send` 发出的 `ClientMessage`（`join / signal / relay / leave`）对应后端 [05 章](./05-backend-signaling.md) 的 `switch` 分支。
- 前端 `onMessage` 收到的 `ServerMessage`（`joined / peer-joined / peer-left / signal / relay / error`）对应后端回推消息。
- 二进制方向：`sendBinary` 上行、`onBinary` 下行，只在中继兜底时使用。

## 小结

这一层把浏览器原生 `WebSocket` 包成带类型回调的客户端，隔离了协议细节。下一章实现直连通道的核心——WebRTC 连接与数据通道管理 → [08 章 · WebRTC 连接管理](./08-frontend-webrtc.md)。
