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
    channel.onopen = () => this.events.onChannelOpened(this.peerId)
    channel.onmessage = (e) => this.events.onChannelMessage(this.peerId, e.data as string | ArrayBuffer)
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

/** 当前浏览器是否支持 WebRTC；不支持时上层直接走 WebSocket 中继兜底 */
const webrtcSupported = typeof RTCPeerConnection !== 'undefined'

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
