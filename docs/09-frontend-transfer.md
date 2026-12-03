# 09 · 文件分片收发与状态管理

## 目标

实现 `frontend/src/transfer.ts`：这是前端最核心的模块。负责选文件预检、通道选择（WebRTC 优先，中继兜底）、分片读取与发送、接收分片归属、进度统计，以及「待保存 / 保存 / 丢弃 / 取消」整套状态机。直连和中继两条通道在这一层被统一成相同的收发接口。

## 核心数据结构

```ts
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
```

- `outgoing`：每条正在发送的传输；`incoming`：每条正在接收的传输。
- `incomingByPeer`：peerId → 接收会话，用于把直连分片归属到正确会话。
- `activeRelayTransferId`：中继二进制帧不带来源，按「当前活动的中继会话」归属。

## 完整源码 `frontend/src/transfer.ts`

```ts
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
  private incomingByPeer = new Map<string, string>()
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
    inc.chunks = []
    this.updateRecord(transferId, { status: 'received', loaded: inc.meta.size })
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
```

## 发送流程

### 预检与通道选择（`sendFiles`）

逐个文件处理：

1. 超过大小上限：直接建一条 `error` 记录（`超过大小上限`），不进入传输。
2. `pickChannel`：WebRTC 通道就绪选 `webrtc`；否则中继开启选 `relay`；都不可用记 `error`（`无可用直连 / 中继通道`）。
3. 建 `waiting` 记录和 `outgoing` 条目，进入 `transferOutgoing`。

### 分片循环（`transferOutgoing`）

1. 先发 `meta` 控制消息（文件名、大小、类型）。
2. `while` 按 `CHUNK_SIZE` 切片：
   - 每轮开头检查 `aborted`；
   - `file.slice` 读取一片并转 `ArrayBuffer`；
   - WebRTC 通道先 `waitForDrain` 背压（见 [08 章](./08-frontend-webrtc.md)），等待后再查一次中止；中继通道 `setTimeout(0)` 让出主线程；
   - `sendChunk` 发出，累加 `offset` 并更新进度。
3. 发完发 `done`，记录置 `done`（发送方「已发送」）。
4. 出错：区分主动中止（`aborted`）与真实失败——中止发 `abort` 控制消息并记 `aborted`；否则记 `error`（`发送失败`）。
5. `finally` 从 `outgoing` 移除条目。

### 两条通道的控制消息差异

`sendControl` 按通道序列化：

- **WebRTC**：通道本身可发文本，直接把 `Control` JSON 发过去；
- **中继**：转成 `RelayPayload`，`meta` → `event: 'start'` 带 `meta`；`done` / `abort` 对应事件名，经 `relay` 消息发给后端转发。

## 接收流程

### 分片归属（`handleChunk`）

- 直连分片带 `peerId`，从 `incomingByPeer` 查会话；
- 中继二进制帧不带来源，回退到 `activeRelayTransferId`；
- 查到会话后把分片 push 进 `chunks`，累加 `loaded` 并刷新进度。

### 收齐进入待保存（`finalizeIncoming`）

收到 `done` 后：

1. 用 `chunks` 合并成 `Blob`（带 MIME 类型），随即清空 `chunks` 释放数组引用；
2. 状态置 `received`（待保存），**不自动下载**；
3. 清掉分片归属映射，但保留 `incoming` 条目供保存 / 丢弃取用 Blob。

> 为什么不自动下载：浏览器「另存为」对话框里点取消，网页无法感知是否真的落盘；自动下载还会在多文件时连环堆文件。收齐后停在待保存，由用户显式决定，状态更诚实。

### 保存（`saveReceived`）

1. 没有对象 URL 时用 `URL.createObjectURL(blob)` 创建；
2. 构造临时 `<a download>` 触发浏览器下载；
3. 状态置 `saved`；延迟 10 秒再 `revokeObjectURL`，确保浏览器已开始下载。

### 丢弃（`discardReceived`）

释放对象 URL 和 Blob 引用，状态置 `aborted`（文案「已丢弃」），删除 `incoming` 条目。

### 取消（`cancelTransfer`）

- **发送中**：把 `out.aborted` 置真，发送循环在下一片前停下，随后走 catch 分支通知对端。
- **接收中 / 待保存**：释放内存，发 `abort` 控制消息通知发送方停止，记 `aborted`（「已取消」），清理归属映射。

收到对端 `abort` 时（`handleControl` 的 `abort` 分支）：释放接收方资源；若对应条目是我方正在发送的传输，置 `out.aborted` 让发送循环停下来。

## 中继消息适配（`handleRelayMessage`）

中继控制消息是 `RelayPayload` 形状，在这里翻译成统一的 `Control`：`start+meta` → `meta`，`done` → `done`，`abort` → `abort`。这样接收侧逻辑对两条通道一致。

## 小结

传输层把「直连 / 中继」「发送 / 接收」「进度 / 状态 / 操作」都收敛到一个管理器里，对外只暴露记录列表和保存 / 丢弃 / 取消动作。下一章看这些记录和设备列表如何渲染到页面 → [10 章 · UI 渲染与交互](./10-frontend-ui.md)。
