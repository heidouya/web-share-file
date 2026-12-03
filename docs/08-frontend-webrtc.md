# 08 · WebRTC 连接管理

## 目标

实现 `frontend/src/webrtc.ts`：管理到每个远端设备的一条 `RTCPeerConnection` 和一个数据通道，完成 offer / answer / ICE 信令交换，提供通道就绪判断、消息发送和发送背压，并规避两端同时发起连接的 glare 问题。

## 前置概念（不展开成理论）

- **RTCPeerConnection**：一条到对端的 WebRTC 连接，负责网络协商和媒体 / 数据传输。
- **数据通道（RTCDataChannel）**：连接建立后在设备之间直接收发二进制和文本的通道，文件分片优先走这里。
- **信令**：WebRTC 自己不知道对方地址，需要通过后端中转 `offer`、`answer`、`ICE candidate`（见 [05 章](./05-backend-signaling.md)）。
- **背压**：发送速度不能超过通道排空速度，否则发送缓冲堆爆，`send()` 会抛 `Trying to send too much data`。

## 完整源码 `frontend/src/webrtc.ts`

```ts
/**
 * WebRTC 连接管理：每个远端设备对应一条 RTCPeerConnection 和一个数据通道。
 * 优先 P2P 直连；连接失败时由上层切换到 WebSocket 中继兜底。
 */
import type { SignalingClient } from './signaling.js'
import type { PeerInfo, SignalPayload } from './types.js'

export interface WebRtcEvents {
  /** 数据通道已打开，可直连发送 */
  onChannelOpened: (peerId: string) => void
  /** 收到数据通道消息（文本控制消息或二进制分片） */
  onChannelMessage: (peerId: string, data: string | ArrayBuffer) => void
  /** 直连状态变化：failed / disconnected 时上层可切换中继 */
  onConnectionState: (peerId: string, state: RTCPeerConnectionState) => void
}

/** 当前浏览器是否支持 WebRTC；不支持时上层直接走 WebSocket 中继兜底 */
const webrtcSupported = typeof RTCPeerConnection !== 'undefined'

/**
 * 发送背压水位：缓冲超过高水位时暂停发送，等降到低水位再继续，
 * 避免数据通道缓冲堆爆后 send() 抛出 “Trying to send too much data”。
 */
const HIGH_WATERMARK = 4 * 1024 * 1024 // 4MB：超过即等待
const LOW_WATERMARK = 1 * 1024 * 1024 // 1MB：降到该水位触发 bufferedamountlow

/** 单条到远端设备的 WebRTC 连接 */
class PeerLink {
  readonly pc: RTCPeerConnection
  private channel: RTCDataChannel | null = null

  constructor(
    readonly peerId: string,
    iceServers: RTCIceServer[],
    private readonly signaling: SignalingClient,
    private readonly events: WebRtcEvents
  ) {
    this.pc = new RTCPeerConnection({ iceServers })

    this.pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.signaling.send({
          type: 'signal',
          to: this.peerId,
          payload: { kind: 'ice', data: e.candidate.toJSON() }
        })
      }
    }

    this.pc.onconnectionstatechange = () => {
      this.events.onConnectionState(this.peerId, this.pc.connectionState)
    }

    // 应答方（接收方）通过 ondatachannel 拿到通道
    this.pc.ondatachannel = (e) => this.attachChannel(e.channel)
  }

  /** 发起方创建数据通道 */
  createChannel(): void {
    const channel = this.pc.createDataChannel('file', { ordered: true })
    this.attachChannel(channel)
  }

  private attachChannel(channel: RTCDataChannel): void {
    this.channel = channel
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = LOW_WATERMARK
    channel.onopen = () => this.events.onChannelOpened(this.peerId)
    channel.onmessage = (e) => this.events.onChannelMessage(this.peerId, e.data as string | ArrayBuffer)
  }

  /**
   * 背压等待：通道缓冲高于高水位时，等其排空到低水位（或通道关闭 / 出错）后再继续发送。
   * 缓冲不高时立即返回。
   */
  drainIfNeeded(highWatermark: number): Promise<void> {
    const ch = this.channel
    if (!ch || ch.readyState !== 'open' || ch.bufferedAmount <= highWatermark) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const release = () => resolve()
      ch.addEventListener('bufferedamountlow', release, { once: true })
      ch.addEventListener('close', release, { once: true })
      ch.addEventListener('error', release, { once: true })
    })
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    this.createChannel()
    const offer = await this.pc.createOffer()
    await this.pc.setLocalDescription(offer)
    return this.pc.localDescription!.toJSON()
  }

  async acceptOffer(offer: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    await this.pc.setRemoteDescription(offer)
    const answer = await this.pc.createAnswer()
    await this.pc.setLocalDescription(answer)
    return this.pc.localDescription!.toJSON()
  }

  async acceptAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    await this.pc.setRemoteDescription(answer)
  }

  async addIce(candidate: RTCIceCandidateInit): Promise<void> {
    try {
      await this.pc.addIceCandidate(candidate)
    } catch {
      /* 忽略过期或无效候选 */
    }
  }

  get channelReady(): boolean {
    return this.channel?.readyState === 'open'
  }

  send(data: string | ArrayBuffer): void {
    if (!this.channelReady) return
    if (typeof data === 'string') this.channel!.send(data)
    else this.channel!.send(data)
  }

  close(): void {
    this.channel?.close()
    this.pc.close()
  }
}

/** 管理房间内到所有设备的 WebRTC 连接 */
export class WebRtcManager {
  private links = new Map<string, PeerLink>()

  constructor(
    private readonly signaling: SignalingClient,
    private readonly iceServers: RTCIceServer[],
    private readonly events: WebRtcEvents
  ) {}

  /** 作为已有成员，向新加入的设备发起连接（避免双向同时发起产生 glare） */
  async connectTo(peer: PeerInfo): Promise<void> {
    if (!webrtcSupported || this.links.has(peer.id)) return
    const link = new PeerLink(peer.id, this.iceServers, this.signaling, this.events)
    this.links.set(peer.id, link)
    const offer = await link.createOffer()
    this.signaling.send({ type: 'signal', to: peer.id, payload: { kind: 'offer', data: offer } })
  }

  /** 处理后端转发来的信令 */
  async handleSignal(from: string, payload: SignalPayload): Promise<void> {
    if (!webrtcSupported) return
    let link = this.links.get(from)
    if (!link) {
      link = new PeerLink(from, this.iceServers, this.signaling, this.events)
      this.links.set(from, link)
    }

    switch (payload.kind) {
      case 'offer': {
        const answer = await link.acceptOffer(payload.data as RTCSessionDescriptionInit)
        this.signaling.send({ type: 'signal', to: from, payload: { kind: 'answer', data: answer } })
        break
      }
      case 'answer':
        await link.acceptAnswer(payload.data as RTCSessionDescriptionInit)
        break
      case 'ice':
        await link.addIce(payload.data as RTCIceCandidateInit)
        break
    }
  }

  channelReady(peerId: string): boolean {
    return this.links.get(peerId)?.channelReady ?? false
  }

  /** 等待指定通道排空到高水位以下，供发送循环做背压 */
  async waitForDrain(peerId: string): Promise<void> {
    await this.links.get(peerId)?.drainIfNeeded(HIGH_WATERMARK)
  }

  sendTo(peerId: string, data: string | ArrayBuffer): boolean {
    const link = this.links.get(peerId)
    if (!link?.channelReady) return false
    link.send(data)
    return true
  }

  remove(peerId: string): void {
    this.links.get(peerId)?.close()
    this.links.delete(peerId)
  }

  closeAll(): void {
    for (const link of this.links.values()) link.close()
    this.links.clear()
  }
}
```

## 单条连接 `PeerLink`

### 构造

创建 `RTCPeerConnection`，注入 `iceServers`（STUN / 可选 TURN，由前端在 [11 章](./11-frontend-main.md) 组装）。绑定三个事件：

- `onicecandidate`：本地收集到候选地址，通过信令发给对端；
- `onconnectionstatechange`：连接状态变化通知上层（用于在 `failed / disconnected` 时回退中继）；
- `ondatachannel`：对端创建的通道到达时附加到本地。

### 两条创建通道的路径

WebRTC 约定只有一方创建数据通道：

- **发起方**：`createOffer()` 内先 `createDataChannel('file', { ordered: true })`，再生成 offer。`ordered: true` 保证分片按序到达。
- **应答方**：不主动创建，在 `ondatachannel` 里拿到对端通道。

### 信令交换流程

| 步骤 | 发起方 | 应答方 |
| --- | --- | --- |
| 1 | `createOffer()` → 本地 SDP | — |
| 2 | offer 经信令发出 | `acceptOffer` 设远端描述 → 生成 answer |
| 3 | `acceptAnswer` 设远端描述 | answer 经信令发回 |
| 4 | 双方互换 ICE candidate | `addIce` 逐个添加 |

`addIce` 包了 `try/catch`，过期或无效候选直接忽略，不中断连接。

## 避免 glare（双向同时发起）

如果两台设备同时调用 `createOffer`，两条连接会互相冲突。约定：**房间内已有成员向新加入设备发起**，新加入设备只应答。

- 后端广播 `peer-joined` 后，已有成员调 `connectTo(peer)` 发 offer；
- 新设备收到 offer 走 `acceptOffer` 路径，不主动发起。

`connectTo` 里还判重：`links.has(peer.id)` 时不再重复建连。

## 发送背压（大文件关键）

### 问题

文件按 256KB 分片连续 `channel.send()`。若对端接收较慢，本地发送缓冲 `bufferedAmount` 持续堆积，超过浏览器上限后下一次 `send()` 直接抛 `OperationError: Trying to send too much data`，大文件（如几十 MB 视频）必现。

### 实现

- `attachChannel` 时设置 `bufferedAmountLowThreshold = LOW_WATERMARK`（1MB）；
- `drainIfNeeded(highWatermark)`：缓冲没超高水位（4MB）立即返回；超过则挂一个 Promise，等 `bufferedamountlow`（降到低水位）、`close` 或 `error` 任一事件触发再放行，避免等待悬挂；
- `WebRtcManager.waitForDrain` 透传到对应连接，供发送循环在每片之前 `await`（调用点见 [09 章](./09-frontend-transfer.md)）。

这样发送速度跟随通道实际排空能力，缓冲稳定控制在高、低水位之间。

## 对外能力

| 方法 | 作用 |
| --- | --- |
| `channelReady(peerId)` | 数据通道是否已 `open`，供通道选择判断 |
| `sendTo(peerId, data)` | 通道就绪时发送文本 / 二进制，返回是否发出 |
| `waitForDrain(peerId)` | 发送前等待缓冲排空 |
| `remove(peerId)` | 设备离开时关闭并移除该连接 |
| `closeAll()` | 退出房间时关闭全部连接 |

## 浏览器不支持 WebRTC 时

`webrtcSupported` 检测 `RTCPeerConnection` 是否存在；不支持时 `connectTo` / `handleSignal` 直接跳过，上层把传输回退到 WebSocket 中继。

## 小结

本章封装了直连的建连、信令、收发和背压。下一章在直连与中继之上实现文件分片收发、进度统计和保存 / 丢弃 / 取消状态机 → [09 章 · 文件分片收发与状态管理](./09-frontend-transfer.md)。
