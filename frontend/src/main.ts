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
/** 当前设备是否为房间房主（仅房主展示邀请二维码） */
let isHost = false
/** 各远端设备到本机的连接状态，展示在设备列表徽标中 */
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
      console.log('[wsf] joined', { roomId: msg.roomId, isHost, peers: msg.peers })
      // 己方为新加入设备，等待已有成员发起 WebRTC 连接；己方仅应答
      break
    }
    case 'peer-joined': {
      peers = [...peers.filter((p) => p.id !== msg.peer.id), msg.peer]
      peerStatus.set(msg.peer.id, 'connecting')
      ui.renderPeers(peers, selfId, peerStatus)
      ui.toast(`${msg.peer.name} 加入房间`)
      console.log('[wsf] peer-joined', msg.peer)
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
      console.log('[wsf] peer-left', msg.peerId)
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
      console.log('[wsf] channel opened', peerId)
    },
    onChannelMessage: (peerId, data) => transfer?.handleChannelMessage(peerId, data),
    onConnectionState: (peerId, state) => {
      console.log('[wsf] webrtc state', peerId, state)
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
