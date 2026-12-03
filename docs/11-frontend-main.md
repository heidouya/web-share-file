# 11 · 入口编排与页面绑定

## 目标

实现 `frontend/src/main.ts`：前端总装入口。负责加载运行配置、组装 ICE 服务器、根据后端消息驱动各模块、把传输操作回调接到 UI、绑定创建 / 加入 / 选文件 / 拖拽 / 离开等页面事件，并支持通过 URL hash 扫码直达加入房间。

## 模块与全局状态

入口持有以下可变状态（会话级，进入房间时初始化、离开时重置）：

```ts
let config: ClientConfig | null = null
let signaling: SignalingClient | null = null
let webrtc: WebRtcManager | null = null
let transfer: TransferManager | null = null
let selfId = ''
let peers: PeerInfo[] = []
let roomPassword = ''
let isHost = false
let peerStatus = new Map<string, PeerConnectionStatus>()
```

- `signaling / webrtc / transfer` 三个模块在 `joinRoom` 时实例化；
- `peerStatus` 维护每个远端设备的连接状态，供设备列表徽标展示。

## 完整源码 `frontend/src/main.ts`

```ts
/**
 * 前端入口：加载运行配置、组装信令 / WebRTC / 传输 / UI，绑定页面交互。
 * 支持通过 URL hash 扫码自动加入：/#room=房间ID&password=密码
 */
import { SignalingClient } from './signaling.js'
import { WebRtcManager } from './webrtc.js'
import { TransferManager } from './transfer.js'
import { Ui } from './ui.js'
import type { ClientConfig, PeerConnectionStatus, PeerInfo, ServerMessage } from './types.js'

const ui = new Ui()
ui.initThemeToggle()

let config: ClientConfig | null = null
let signaling: SignalingClient | null = null
let webrtc: WebRtcManager | null = null
let transfer: TransferManager | null = null
let selfId = ''
let peers: PeerInfo[] = []
let roomPassword = ''
let isHost = false
let peerStatus = new Map<string, PeerConnectionStatus>()

/** 读取后端运行配置（TURN、大小上限、中继开关） */
async function loadConfig(): Promise<void> {
  const res = await fetch('/api/config')
  config = (await res.json()) as ClientConfig
  const hint = document.getElementById('size-limit-hint')!
  hint.textContent = `单文件上限 ${Math.round(config.maxFileSizeBytes / 1024 / 1024)} MB，超限文件将被跳过`
}

/** 生成 ICE 服务器列表：默认公共 STUN + 可选外部 TURN */
function buildIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }]
  if (config && config.turn.urls.length > 0) {
    servers.push({
      urls: config.turn.urls,
      username: config.turn.username || undefined,
      credential: config.turn.credential || undefined
    })
  }
  return servers
}

/** 根据 UA 生成一个粗略的设备展示名 */
function deviceName(): string {
  const ua = navigator.userAgent
  const isMobile = /Mobi|Android|iPhone|iPad/i.test(ua)
  let browser = '浏览器'
  if (/Edg\//.test(ua)) browser = 'Edge'
  else if (/Chrome\//.test(ua)) browser = 'Chrome'
  else if (/Firefox\//.test(ua)) browser = 'Firefox'
  else if (/Safari\//.test(ua)) browser = 'Safari'
  return `${browser} · ${isMobile ? '手机' : '电脑'}`
}

function handleMessage(msg: ServerMessage): void {
  switch (msg.type) {
    case 'joined': {
      selfId = msg.selfId
      isHost = msg.isHost
      peers = msg.peers
      for (const peer of peers) {
        if (peer.id !== selfId) peerStatus.set(peer.id, 'connecting')
      }
      ui.renderPeers(peers, selfId, peerStatus)
      document.getElementById('room-id')!.textContent = msg.roomId
      applyRoomLayout()
      if (isHost) drawJoinQr(msg.roomId)
      ui.showView('room')
      ui.toast(`已加入房间 ${msg.roomId}`)
      break
    }
    case 'peer-joined': {
      peers = [...peers.filter((p) => p.id !== msg.peer.id), msg.peer]
      peerStatus.set(msg.peer.id, 'connecting')
      ui.renderPeers(peers, selfId, peerStatus)
      ui.toast(`${msg.peer.name} 加入房间`)
      // 作为房间内已有成员，向新设备发起 WebRTC 连接
      void webrtc?.connectTo(msg.peer)
      break
    }
    case 'peer-left': {
      peers = peers.filter((p) => p.id !== msg.peerId)
      peerStatus.delete(msg.peerId)
      webrtc?.remove(msg.peerId)
      ui.renderPeers(peers, selfId, peerStatus)
      ui.toast('有设备离开房间')
      break
    }
    case 'signal':
      void webrtc?.handleSignal(msg.from, msg.payload)
      break
    case 'relay':
      transfer?.handleRelayMessage(msg.from, msg.payload)
      break
    case 'error':
      ui.toast(msg.message, 'error')
      break
  }
}

function drawJoinQr(roomId: string): void {
  const params = new URLSearchParams({ room: roomId })
  if (roomPassword) params.set('password', roomPassword)
  const url = `${location.origin}/#${params.toString()}`
  const canvas = document.getElementById('qr-canvas') as HTMLCanvasElement
  void ui.drawQr(canvas, url)
}

/** 根据房主身份控制二维码卡片显隐：非房主只保留房间信息，单列布局 */
function applyRoomLayout(): void {
  const grid = document.getElementById('room-grid')!
  const card = document.getElementById('qr-card')!
  card.classList.toggle('hidden', !isHost)
  grid.classList.toggle('sm:grid-cols-2', isHost)
}

/** 建立信令连接并加入房间 */
function joinRoom(roomId: string, password: string): void {
  resetSession()
  roomPassword = password

  signaling = new SignalingClient({
    onOpen: () => {
      signaling?.send({ type: 'join', roomId, password: password || undefined, name: deviceName() })
    },
    onMessage: handleMessage,
    onBinary: (data) => transfer?.handleRelayBinary(data),
    onClose: () => {
      ui.toast('连接已断开', 'error')
    }
  })

  webrtc = new WebRtcManager(signaling, buildIceServers(), {
    onChannelOpened: (peerId) => {
      peerStatus.set(peerId, 'webrtc')
      ui.renderPeers(peers, selfId, peerStatus)
    },
    onChannelMessage: (peerId, data) => transfer?.handleChannelMessage(peerId, data),
    onConnectionState: (peerId, state) => {
      if (state === 'connected') {
        peerStatus.set(peerId, 'webrtc')
      } else if (state === 'failed' || state === 'disconnected') {
        // 直连中断后，后续传输回退中继；状态在列表徽标中体现，不再弹错误提示
        peerStatus.set(peerId, 'relay')
      }
      ui.renderPeers(peers, selfId, peerStatus)
    }
  })

  transfer = new TransferManager({
    signaling,
    webrtc,
    maxFileSizeBytes: config!.maxFileSizeBytes,
    relayEnabled: config!.relayEnabled,
    onUpdate: (records) => ui.renderTransfers(records)
  })

  ui.setActions({
    onSave: (id) => transfer?.saveReceived(id),
    onDiscard: (id) => transfer?.discardReceived(id),
    onCancel: (id) => transfer?.cancelTransfer(id)
  })

  signaling.connect()
}

function resetSession(): void {
  webrtc?.closeAll()
  signaling?.close()
  signaling = null
  webrtc = null
  transfer = null
  selfId = ''
  peers = []
  roomPassword = ''
  isHost = false
  peerStatus = new Map()
  // 清空上一会话的传输记录，回到空状态（整块隐藏）
  ui.renderTransfers([])
}

/** 收集待发送文件，发送给房间内除自己外的所有设备 */
function handleFiles(files: File[]): void {
  try {
    const targets = peers.filter((p) => p.id !== selfId)
    if (targets.length === 0) {
      ui.toast('房间内暂无其他设备', 'error')
      return
    }
    if (files.length === 0) return

    // 选文件时本地预检：超限文件直接跳过并提示，不进入传输流程
    const maxBytes = config?.maxFileSizeBytes ?? Number.POSITIVE_INFINITY
    const valid = files.filter((f) => f.size <= maxBytes)
    const oversized = files.filter((f) => f.size > maxBytes)
    if (oversized.length > 0) {
      const limitMb = Math.round(maxBytes / 1024 / 1024)
      ui.toast(`${oversized.length} 个文件超过 ${limitMb}MB 上限，已跳过`, 'error')
    }
    if (valid.length === 0) return

    for (const target of targets) {
      void transfer?.sendFiles(target.id, valid)
    }
  } catch (err) {
    console.error('[wsf] handleFiles failed', err)
    ui.toast(err instanceof Error ? err.message : '选择文件失败', 'error')
  }
}

function bindUi(): void {
  document.getElementById('btn-create')!.addEventListener('click', async () => {
    const password = (document.getElementById('create-password') as HTMLInputElement).value.trim()
    try {
      const res = await fetch('/api/room', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      })
      const data = (await res.json()) as { roomId?: string; error?: string }
      if (!res.ok || !data.roomId) throw new Error(data.error || '创建房间失败')
      joinRoom(data.roomId, password)
    } catch (err) {
      ui.toast(err instanceof Error ? err.message : '创建房间失败', 'error')
    }
  })

  document.getElementById('btn-join')!.addEventListener('click', () => {
    const roomId = (document.getElementById('join-room-id') as HTMLInputElement).value.trim()
    const password = (document.getElementById('join-password') as HTMLInputElement).value.trim()
    if (!roomId) {
      ui.toast('请输入房间 ID', 'error')
      return
    }
    joinRoom(roomId, password)
  })

  const dropzone = document.getElementById('dropzone')!
  const fileInput = document.getElementById('file-input') as HTMLInputElement
  dropzone.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', () => {
    handleFiles([...(fileInput.files ?? [])])
    fileInput.value = ''
  })
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault()
    dropzone.classList.add('border-blue-400')
  })
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('border-blue-400'))
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault()
    dropzone.classList.remove('border-blue-400')
    handleFiles([...(e.dataTransfer?.files ?? [])])
  })

  document.getElementById('btn-leave')!.addEventListener('click', () => {
    signaling?.send({ type: 'leave' })
    resetSession()
    history.replaceState(null, '', '/')
    ui.showView('landing')
  })
}

/** 解析 URL hash，支持扫码直达加入房间 */
function parseHash(): { room?: string; password?: string } {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''))
  return { room: params.get('room') ?? undefined, password: params.get('password') ?? undefined }
}

async function bootstrap(): Promise<void> {
  await loadConfig()
  bindUi()
  const { room, password } = parseHash()
  if (room) joinRoom(room, password ?? '')
}

void bootstrap()
```

## 启动流程 `bootstrap`

1. `loadConfig`：拉取 `/api/config`，把大小上限文案写进上传区提示。
2. `bindUi`：绑定所有页面事件。
3. `parseHash`：从 URL hash 取 `room` / `password`；存在房间 ID 就自动加入（扫码直达）。

## 配置与 ICE

- `loadConfig` 拿到 TURN、大小上限、中继开关。
- `buildIceServers`：默认带两个公共 Google STUN；若配置了外部 TURN，追加 TURN 条目（含用户名 / 凭据）。STUN 用于发现公网地址，TURN 用于直连失败时中转。

## 设备名 `deviceName`

从 `navigator.userAgent` 粗略识别浏览器（Edge / Chrome / Firefox / Safari）和移动 / 桌面，生成类似 `Chrome · 电脑`、`Safari · 手机` 的展示名，发到后端作为设备列表显示。

## 消息分发 `handleMessage`

| 消息 | 处理 |
| --- | --- |
| `joined` | 记录 `selfId / isHost / peers`，远端设备置 `connecting`，渲染列表、填房间 ID、按房主布局、房主画二维码、切到房间视图、提示已加入 |
| `peer-joined` | 追加设备、置连接中、渲染列表、提示；作为已有成员 `connectTo` 发起 WebRTC |
| `peer-left` | 移除设备、删除状态、关闭对应 WebRTC 连接、渲染列表、提示 |
| `signal` | 转给 WebRTC 模块处理信令 |
| `relay` | 转给传输模块处理中继控制消息 |
| `error` | 以错误提示弹出 |

## 组装 `joinRoom`

1. 先 `resetSession()` 清理上一会话。
2. 实例化 `SignalingClient`：打开后发 `join`；消息走 `handleMessage`；二进制走传输模块；关闭提示断连。
3. 实例化 `WebRtcManager`：通道打开 / 连接状态变化时更新 `peerStatus` 并重绘列表；通道消息转给传输模块。
4. 实例化 `TransferManager`：注入信令、WebRTC、上限、中继开关，记录更新回调刷新 UI。
5. `ui.setActions`：把保存 / 丢弃 / 取消回调接到传输模块。
6. `signaling.connect()` 发起连接。

## 文件选择 `handleFiles`

1. 目标 = 除自己外的房间设备；没有目标则提示。
2. 本地预检大小：超限的收集起来提示「N 个文件超过上限，已跳过」，不进入传输。
3. 对每个目标设备调用 `transfer.sendFiles`。

## 页面事件 `bindUi`

- **创建房间**：POST `/api/room`，拿到 `roomId` 后 `joinRoom`；失败弹错误提示。
- **加入房间**：校验房间 ID 非空，连同密码 `joinRoom`。
- **点击上传区**：触发隐藏 `<input type="file" multiple>`；`change` 后把文件交给 `handleFiles`，并清空 `input.value`（否则同名文件不会再次触发 change）。
- **拖拽**：`dragover` 阻止默认并高亮边框，`dragleave` 取消高亮，`drop` 阻止默认、取 `dataTransfer.files` 交给 `handleFiles`。
- **离开房间**：发 `leave`，`resetSession` 清理状态，清掉 URL hash，切回首页视图。

## 二维码直达链接 `drawJoinQr`

拼 `${origin}/#room=<房间ID>&password=<可选密码>` 画成二维码。手机扫码打开页面后，`parseHash` 自动带房间 ID（和密码）加入，无需手抄。

## 小结

入口把各模块按依赖顺序组装：配置 → 信令 → WebRTC → 传输 → UI 回调，并在会话结束时统一释放。下一章看承载这些元素的页面结构 → [12 章 · 页面结构](./12-frontend-html.md)。
