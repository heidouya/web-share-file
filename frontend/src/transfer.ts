/**
 * 文件传输管理：负责分片读取、发送、接收、进度统计与落盘下载。
 * 通道优先级：WebRTC 数据通道直连；直连不可用且服务端开启中继时，走 WebSocket 中继兜底。
 * 说明：v1.0 不做断点续传 / 分片重传；接收端在内存中暂存分片，完成后生成 Blob 下载。
 */
import type { SignalingClient } from './signaling.js'
import type { WebRtcManager } from './webrtc.js'
import type { RelayPayload, TransferRecord } from './types.js'

/** 数据通道 / 中继上的控制消息 */
type Control =
  | { t: 'meta'; transferId: string; name: string; size: number; mimeType: string; channel: 'webrtc' | 'relay' }
  | { t: 'done'; transferId: string }
  | { t: 'abort'; transferId: string; reason?: string }

const CHUNK_SIZE = 256 * 1024 // 256KB 分片，平衡内存与传输效率

/**
 * 生成传输 ID。
 * 注意：crypto.randomUUID() 仅在安全上下文（HTTPS / localhost）可用，
 * 局域网 http 访问时会是 undefined，因此这里做降级，避免选择文件时静默抛错。
 */
function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`
}

interface Outgoing {
  transferId: string
  peerId: string
  file: File
  channel: 'webrtc' | 'relay'
  record: TransferRecord
  /** 用户主动取消后置为 true，发送循环据此中止 */
  aborted: boolean
}

interface Incoming {
  transferId: string
  peerId: string
  meta: { name: string; size: number; mimeType: string }
  chunks: ArrayBuffer[]
  loaded: number
  record: TransferRecord
  /** 收齐后合并出的 Blob，等待用户选择保存或丢弃 */
  blob?: Blob
  /** 保存动作创建的对象 URL，丢弃时释放 */
  url?: string
}

export class TransferManager {
  private records: TransferRecord[] = []
  private outgoing = new Map<string, Outgoing>()
  private incoming = new Map<string, Incoming>()
  /** 每个 peer 当前进行中的接收传输，用于把二进制分片归属到对应会话 */
  private incomingByPeer = new Map<string, string>()
  /** 中继通道当前进行中的接收传输（二进制帧不带来源 peer，按活动会话归属） */
  private activeRelayTransferId: string | null = null

  constructor(
    private readonly deps: {
      signaling: SignalingClient
      webrtc: WebRtcManager
      maxFileSizeBytes: number
      relayEnabled: boolean
      onUpdate: (records: TransferRecord[]) => void
    }
  ) {}

  getRecords(): TransferRecord[] {
    return [...this.records]
  }

  private emit(): void {
    this.deps.onUpdate(this.getRecords())
  }

  private addRecord(record: TransferRecord): void {
    this.records.unshift(record)
    this.emit()
  }

  private updateRecord(transferId: string, patch: Partial<TransferRecord>): void {
    const record = this.records.find((r) => r.transferId === transferId)
    if (record) Object.assign(record, patch)
    this.emit()
  }

  /** 选择当前可用通道：优先 WebRTC，否则中继 */
  private pickChannel(peerId: string): 'webrtc' | 'relay' | null {
    if (this.deps.webrtc.channelReady(peerId)) return 'webrtc'
    if (this.deps.relayEnabled) return 'relay'
    return null
  }

  /** 向指定设备发送一批文件 */
  async sendFiles(peerId: string, files: File[]): Promise<void> {
    for (const file of files) {
      if (file.size > this.deps.maxFileSizeBytes) {
        this.addRecord({
          transferId: uid(),
          peerId,
          direction: 'send',
          name: file.name,
          size: file.size,
          mimeType: file.type,
          loaded: 0,
          status: 'error',
          channel: 'relay',
          error: '超过大小上限'
        })
        continue
      }

      const channel = this.pickChannel(peerId)
      if (!channel) {
        this.addRecord({
          transferId: uid(),
          peerId,
          direction: 'send',
          name: file.name,
          size: file.size,
          mimeType: file.type,
          loaded: 0,
          status: 'error',
          channel: 'relay',
          error: '无可用直连 / 中继通道'
        })
        continue
      }

      const transferId = uid()
      const record: TransferRecord = {
        transferId,
        peerId,
        direction: 'send',
        name: file.name,
        size: file.size,
        mimeType: file.type,
        loaded: 0,
        status: 'waiting',
        channel
      }
      this.addRecord(record)
      this.outgoing.set(transferId, { transferId, peerId, file, channel, record, aborted: false })

      await this.transferOutgoing(transferId)
    }
  }

  /** 执行单个文件的分片发送 */
  private async transferOutgoing(transferId: string): Promise<void> {
    const out = this.outgoing.get(transferId)
    if (!out) return
    const { peerId, file, channel, record } = out

    this.updateRecord(transferId, { status: 'transferring' })

    const meta: Control = {
      t: 'meta',
      transferId,
      name: file.name,
      size: file.size,
      mimeType: file.type,
      channel
    }
    this.sendControl(peerId, channel, meta)

    try {
      let offset = 0
      while (offset < file.size) {
        if (out.aborted) throw new DOMException('canceled', 'AbortError')
        const slice = file.slice(offset, offset + CHUNK_SIZE)
        const buffer = await slice.arrayBuffer()

        // WebRTC 背压：通道缓冲过高时等其排空，避免 send() 因缓冲超限抛错
        if (channel === 'webrtc') {
          await this.deps.webrtc.waitForDrain(peerId)
          if (out.aborted) throw new DOMException('canceled', 'AbortError')
        } else {
          // 中继通道让出事件循环，避免长时间独占主线程
          await new Promise((r) => setTimeout(r, 0))
        }

        this.sendChunk(peerId, channel, buffer)
        offset += buffer.byteLength
        record.loaded = offset
        this.updateRecord(transferId, { loaded: offset })
      }
      this.sendControl(peerId, channel, { t: 'done', transferId })
      this.updateRecord(transferId, { status: 'done', loaded: file.size })
    } catch (err) {
      const aborted = out.aborted || (err instanceof DOMException && err.name === 'AbortError')
      this.sendControl(peerId, channel, { t: 'abort', transferId, reason: aborted ? '已取消' : String(err) })
      this.updateRecord(transferId, {
        status: aborted ? 'aborted' : 'error',
        error: aborted ? '已取消' : '发送失败'
      })
    } finally {
      this.outgoing.delete(transferId)
    }
  }

  private sendControl(peerId: string, channel: 'webrtc' | 'relay', ctrl: Control): void {
    const text = JSON.stringify(ctrl)
    if (channel === 'webrtc') {
      this.deps.webrtc.sendTo(peerId, text)
    } else {
      const payload: RelayPayload = {
        transferId: ctrl.transferId,
        meta: ctrl.t === 'meta' ? { name: ctrl.name, size: ctrl.size, mimeType: ctrl.mimeType } : undefined,
        event: ctrl.t === 'meta' ? 'start' : ctrl.t === 'done' ? 'done' : 'abort'
      }
      this.deps.signaling.send({ type: 'relay', to: peerId, payload })
    }
  }

  private sendChunk(peerId: string, channel: 'webrtc' | 'relay', buffer: ArrayBuffer): void {
    if (channel === 'webrtc') {
      this.deps.webrtc.sendTo(peerId, buffer)
    } else {
      this.deps.signaling.sendBinary(buffer)
    }
  }

  /** 处理 WebRTC 数据通道消息 */
  handleChannelMessage(peerId: string, data: string | ArrayBuffer): void {
    if (typeof data === 'string') {
      this.handleControl(peerId, 'webrtc', JSON.parse(data) as Control)
    } else {
      this.handleChunk(peerId, data)
    }
  }

  /** 处理中继控制消息 */
  handleRelayMessage(from: string, payload: RelayPayload): void {
    if (payload.event === 'start' && payload.meta) {
      const ctrl: Control = {
        t: 'meta',
        transferId: payload.transferId,
        name: payload.meta.name,
        size: payload.meta.size,
        mimeType: payload.meta.mimeType,
        channel: 'relay'
      }
      this.handleControl(from, 'relay', ctrl)
    } else if (payload.event === 'done') {
      this.handleControl(from, 'relay', { t: 'done', transferId: payload.transferId })
    } else if (payload.event === 'abort') {
      this.handleControl(from, 'relay', { t: 'abort', transferId: payload.transferId })
    }
  }

  /** 处理中继二进制分片（归属当前活动的中继接收会话） */
  handleRelayBinary(data: ArrayBuffer): void {
    this.handleChunk('', data)
  }

  private handleControl(peerId: string, channel: 'webrtc' | 'relay', ctrl: Control): void {
    switch (ctrl.t) {
      case 'meta': {
        if (ctrl.size > this.deps.maxFileSizeBytes) {
          this.updateRecord(ctrl.transferId, { status: 'error', error: '文件超过大小上限' })
          return
        }
        const record: TransferRecord = {
          transferId: ctrl.transferId,
          peerId,
          direction: 'receive',
          name: ctrl.name,
          size: ctrl.size,
          mimeType: ctrl.mimeType,
          loaded: 0,
          status: 'transferring',
          channel
        }
        this.addRecord(record)
        this.incoming.set(ctrl.transferId, {
          transferId: ctrl.transferId,
          peerId,
          meta: { name: ctrl.name, size: ctrl.size, mimeType: ctrl.mimeType },
          chunks: [],
          loaded: 0,
          record
        })
        this.incomingByPeer.set(peerId, ctrl.transferId)
        if (channel === 'relay') this.activeRelayTransferId = ctrl.transferId
        break
      }
      case 'done': {
        this.finalizeIncoming(ctrl.transferId)
        break
      }
      case 'abort': {
        const inc = this.incoming.get(ctrl.transferId)
        if (inc) {
          if (inc.url) URL.revokeObjectURL(inc.url)
          this.incomingByPeer.delete(inc.peerId)
          this.incoming.delete(ctrl.transferId)
        }
        // 对端中止了一条我方正在发送的传输：置中止标记，发送循环在下一片前停下
        const out = this.outgoing.get(ctrl.transferId)
        if (out) out.aborted = true
        this.updateRecord(ctrl.transferId, { status: 'aborted', error: ctrl.reason ?? '已中止' })
        if (this.activeRelayTransferId === ctrl.transferId) this.activeRelayTransferId = null
        break
      }
    }
  }

  private handleChunk(peerId: string, data: ArrayBuffer): void {
    const transferId = this.incomingByPeer.get(peerId) ?? this.activeRelayTransferId
    if (!transferId) return
    const inc = this.incoming.get(transferId)
    if (!inc) return
    inc.chunks.push(data)
    inc.loaded += data.byteLength
    this.updateRecord(transferId, { loaded: inc.loaded })
  }

  /** 接收完成：合并分片为 Blob，进入“待保存”状态，等待用户手动保存或丢弃 */
  private finalizeIncoming(transferId: string): void {
    const inc = this.incoming.get(transferId)
    if (!inc) return

    inc.blob = new Blob(inc.chunks, { type: inc.meta.mimeType || 'application/octet-stream' })
    // 分片已合并进 Blob，释放数组引用以节省内存
    inc.chunks = []
    this.updateRecord(transferId, { status: 'received', loaded: inc.meta.size })
    // 分片归属映射已不再需要，但保留 incoming 条目供保存 / 丢弃操作取用 Blob
    this.incomingByPeer.delete(inc.peerId)
    if (this.activeRelayTransferId === transferId) this.activeRelayTransferId = null
  }

  /** 保存已收齐的文件：创建对象 URL 并触发浏览器下载 */
  saveReceived(transferId: string): void {
    const inc = this.incoming.get(transferId)
    if (!inc?.blob) return

    if (!inc.url) inc.url = URL.createObjectURL(inc.blob)
    const a = document.createElement('a')
    a.href = inc.url
    a.download = inc.meta.name
    document.body.appendChild(a)
    a.click()
    a.remove()

    this.updateRecord(transferId, { status: 'saved' })
    // 延迟释放对象 URL，确保浏览器已开始下载
    const url = inc.url
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    inc.url = undefined
  }

  /** 丢弃已收齐的文件：释放内存中的 Blob，标记为已中止 */
  discardReceived(transferId: string): void {
    const inc = this.incoming.get(transferId)
    if (!inc) return
    if (inc.url) URL.revokeObjectURL(inc.url)
    inc.blob = undefined
    this.updateRecord(transferId, { status: 'aborted', error: '已丢弃' })
    this.incoming.delete(transferId)
  }

  /**
   * 取消一条传输：
   * - 发送中：置中止标记，发送循环停止并通知对端；
   * - 接收中 / 待保存：丢弃分片与 Blob，并通知对端中止。
   */
  cancelTransfer(transferId: string): void {
    const out = this.outgoing.get(transferId)
    if (out) {
      out.aborted = true
      return
    }

    const inc = this.incoming.get(transferId)
    if (inc) {
      if (inc.url) URL.revokeObjectURL(inc.url)
      inc.blob = undefined
      this.sendControl(inc.peerId, inc.record.channel, { t: 'abort', transferId, reason: '已取消' })
      this.updateRecord(transferId, { status: 'aborted', error: '已取消' })
      this.incoming.delete(transferId)
      this.incomingByPeer.delete(inc.peerId)
      if (this.activeRelayTransferId === transferId) this.activeRelayTransferId = null
    }
  }
}
