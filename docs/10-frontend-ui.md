# 10 · UI 渲染与交互

## 目标

实现 `frontend/src/ui.ts`：不引入框架，直接操作 DOM。负责视图切换、设备列表与连接状态徽标、传输记录列表与进度条、操作按钮（保存 / 丢弃 / 取消）、提示消息、深浅色主题切换和二维码绘制。操作回调由入口编排注入，UI 本身不直接调用传输层。

## 完整源码 `frontend/src/ui.ts`

```ts
/**
 * UI 渲染与交互：视图切换、设备列表、传输进度、提示消息、主题切换、二维码绘制。
 * 不引入重型框架，直接操作 DOM。
 */
import QRCode from 'qrcode'
import type { PeerConnectionStatus, PeerInfo, TransferRecord } from './types.js'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value.toFixed(1)} ${units[i]}`
}

export class Ui {
  private readonly landing = document.getElementById('view-landing')!
  private readonly room = document.getElementById('view-room')!
  private readonly peerList = document.getElementById('peer-list')!
  private readonly transferList = document.getElementById('transfer-list')!
  private readonly transferSection = document.getElementById('transfer-section')!
  private readonly toastRoot = document.getElementById('toast-root')!

  /** 传输记录操作回调，由主流程注入 */
  private actions: {
    onSave: (transferId: string) => void
    onDiscard: (transferId: string) => void
    onCancel: (transferId: string) => void
  } = {
    onSave: () => undefined,
    onDiscard: () => undefined,
    onCancel: () => undefined
  }

  setActions(actions: Partial<Ui['actions']>): void {
    Object.assign(this.actions, actions)
  }

  showView(view: 'landing' | 'room'): void {
    this.landing.classList.toggle('hidden', view !== 'landing')
    this.room.classList.toggle('hidden', view !== 'room')
  }

  renderPeers(peers: PeerInfo[], selfId: string, statuses: Map<string, PeerConnectionStatus>): void {
    this.peerList.innerHTML = ''
    for (const peer of peers) {
      const li = document.createElement('li')
      li.className = 'flex items-center gap-2'

      const isSelf = peer.id === selfId
      const status = statuses.get(peer.id) ?? 'connecting'
      const dot = document.createElement('span')
      dot.className = `inline-block h-2 w-2 rounded-full ${this.statusDotClass(isSelf, status)}`

      const label = document.createElement('span')
      label.textContent = isSelf ? `${peer.name}（我）` : peer.name

      li.append(dot, label)

      if (!isSelf) {
        const badge = document.createElement('span')
        badge.className = 'ml-auto rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-500 dark:bg-gray-700 dark:text-gray-300'
        badge.textContent = this.statusLabel(status)
        li.appendChild(badge)
      }

      this.peerList.appendChild(li)
    }
  }

  private statusDotClass(isSelf: boolean, status: PeerConnectionStatus): string {
    if (isSelf) return 'bg-green-500'
    switch (status) {
      case 'webrtc':
        return 'bg-green-500'
      case 'relay':
        return 'bg-amber-500'
      case 'connecting':
        return 'bg-gray-400'
    }
  }

  private statusLabel(status: PeerConnectionStatus): string {
    switch (status) {
      case 'webrtc':
        return 'P2P 直连'
      case 'relay':
        return '中继'
      case 'connecting':
        return '连接中'
    }
  }

  renderTransfers(records: TransferRecord[]): void {
    this.transferList.innerHTML = ''
    // 无记录时整块隐藏标题与列表，避免在空状态下留下孤立标题
    this.transferSection.classList.toggle('hidden', records.length === 0)
    if (records.length === 0) return

    for (const record of records) {
      const li = document.createElement('li')
      li.className = 'rounded-xl border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-800'

      const head = document.createElement('div')
      head.className = 'flex items-center justify-between gap-2 text-sm'
      const title = document.createElement('span')
      title.className = 'truncate font-medium'
      title.textContent = `${record.direction === 'send' ? '发送' : '接收'} · ${record.name}`
      const status = document.createElement('span')
      status.className = 'shrink-0 text-xs'
      status.textContent = this.statusText(record)
      head.append(title, status)

      const meta = document.createElement('div')
      meta.className = 'mt-1 text-xs text-gray-500 dark:text-gray-400'
      meta.textContent = `${formatSize(record.size)} · ${record.channel === 'webrtc' ? 'P2P 直连' : '中继兜底'}`

      // 进度条
      const barWrap = document.createElement('div')
      barWrap.className = 'mt-2 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-700'
      const bar = document.createElement('div')
      const ratio = record.size > 0 ? record.loaded / record.size : 0
      bar.className = 'h-full rounded-full bg-blue-600'
      bar.style.width = `${Math.min(100, ratio * 100).toFixed(1)}%`
      barWrap.appendChild(bar)

      const actions = this.buildActions(record)
      li.append(head, meta, barWrap)
      if (actions) li.appendChild(actions)
      this.transferList.appendChild(li)
    }
  }

  /** 根据传输状态生成操作按钮行：待保存给保存/丢弃，传输中给取消 */
  private buildActions(record: TransferRecord): HTMLElement | null {
    const row = document.createElement('div')
    row.className = 'mt-2 flex items-center gap-2'

    if (record.status === 'received') {
      const save = document.createElement('button')
      save.className = 'rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700'
      save.textContent = '保存'
      save.addEventListener('click', () => this.actions.onSave(record.transferId))

      const discard = document.createElement('button')
      discard.className = 'rounded-lg border border-gray-300 px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700'
      discard.textContent = '丢弃'
      discard.addEventListener('click', () => this.actions.onDiscard(record.transferId))

      row.append(save, discard)
      return row
    }

    if (record.status === 'waiting' || record.status === 'transferring') {
      const cancel = document.createElement('button')
      cancel.className = 'rounded-lg border border-gray-300 px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700'
      cancel.textContent = '取消'
      cancel.addEventListener('click', () => this.actions.onCancel(record.transferId))
      row.appendChild(cancel)
      return row
    }

    return null
  }

  private statusText(record: TransferRecord): string {
    switch (record.status) {
      case 'waiting':
        return '等待中'
      case 'transferring':
        return `${formatSize(record.loaded)} / ${formatSize(record.size)}`
      case 'done':
        return record.direction === 'send' ? '已发送' : '完成'
      case 'received':
        return '待保存'
      case 'saved':
        return '已保存'
      case 'error':
        return `失败：${record.error ?? '未知错误'}`
      case 'aborted':
        return record.error ?? '已中止'
    }
  }

  toast(message: string, type: 'info' | 'error' = 'info'): void {
    // 单条提示槽位：新提示替换旧提示，避免多个弹窗同时堆叠
    this.toastRoot.innerHTML = ''
    const el = document.createElement('div')
    el.className = `rounded-lg px-4 py-2 text-sm text-white shadow ${
      type === 'error' ? 'bg-red-500' : 'bg-gray-800 dark:bg-gray-100 dark:text-gray-900'
    }`
    el.textContent = message
    this.toastRoot.appendChild(el)
    setTimeout(() => el.remove(), 4000)
  }

  async drawQr(canvas: HTMLCanvasElement, text: string): Promise<void> {
    await QRCode.toCanvas(canvas, text, { width: 180, margin: 1, color: { dark: '#111827', light: '#ffffff' } })
  }

  /** 初始化深浅色主题切换，偏好写入 localStorage；图标随当前模式切换 */
  initThemeToggle(): void {
    const btn = document.getElementById('theme-toggle')!
    const sun = document.getElementById('icon-sun')!
    const moon = document.getElementById('icon-moon')!

    const syncIcon = () => {
      const dark = document.documentElement.classList.contains('dark')
      // 浅色显示月亮（可切到深色），深色显示太阳（可切回浅色）
      sun.classList.toggle('hidden', !dark)
      moon.classList.toggle('hidden', dark)
    }

    const saved = localStorage.getItem('wsf-theme')
    if (saved) document.documentElement.classList.toggle('dark', saved === 'dark')
    syncIcon()

    btn.addEventListener('click', () => {
      const dark = !document.documentElement.classList.contains('dark')
      document.documentElement.classList.toggle('dark', dark)
      localStorage.setItem('wsf-theme', dark ? 'dark' : 'light')
      syncIcon()
    })
  }
}
```

## 视图切换

`showView` 通过 `hidden` 类在首页视图和房间视图之间切换，两个视图是 HTML 里预先写好的两个 `<section>`（见 [12 章](./12-frontend-html.md)）。

## 设备列表 `renderPeers`

- 每次渲染先清空 `peerList.innerHTML`，再按 `peers` 重建。
- 自己的条目标注「（我）」，状态点恒为绿色，不显示连接徽标。
- 其他设备按 `statuses` 取连接状态：
  - 圆点颜色：`webrtc` 绿、`relay` 橙、`connecting` 灰；
  - 右侧徽标文案：`P2P 直连 / 中继 / 连接中`。

连接状态由入口编排维护在 `peerStatus` Map 里，UI 只负责展示。

## 传输记录 `renderTransfers`

### 空状态处理

记录为空时，整块 `transfer-section`（标题 + 列表）隐藏，避免空状态下留下孤立标题；非空时恢复显示。

### 每条记录卡片

自上而下：

1. **头部**：方向（发送 / 接收）+ 文件名；右侧状态文案。
2. **元信息**：文件大小 + 通道（P2P 直连 / 中继兜底）。
3. **进度条**：宽度 = `loaded / size`，封顶 100%。
4. **操作按钮行**：由 `buildActions` 按状态生成。

### 操作按钮 `buildActions`

| 状态 | 按钮 | 回调 |
| --- | --- | --- |
| `received`（待保存） | 保存（主按钮）、丢弃 | `onSave` / `onDiscard` |
| `waiting` / `transferring` | 取消 | `onCancel` |
| 其他状态 | 不渲染按钮行 | — |

回调通过 `setActions` 注入，UI 不直接引用传输管理器，保持分层。

### 状态文案 `statusText`

| 状态 | 文案 |
| --- | --- |
| `waiting` | 等待中 |
| `transferring` | `已收 / 已发字节` |
| `done` | 发送方「已发送」 |
| `received` | 待保存 |
| `saved` | 已保存 |
| `error` | `失败：原因` |
| `aborted` | `已中止`（或记录里的具体原因：已取消 / 已丢弃） |

## 提示消息 `toast`

单槽位设计：新提示进来先清空 `toastRoot`，替换旧提示，避免多个弹窗堆叠。`error` 用红色，普通信息用深灰（深色模式反转）；4 秒后自动移除元素。

## 二维码 `drawQr`

用 `qrcode` 库把加入链接画到 `<canvas>` 上，固定 180px、1px 边距。链接内容由入口编排拼好（房间 ID + 可选密码的 URL hash）。

## 主题切换 `initThemeToggle`

- 首次读取 `localStorage` 的 `wsf-theme`，恢复上次的深浅偏好；
- 点击按钮切换 `<html>` 上的 `dark` 类，写回 `localStorage`；
- `syncIcon` 根据当前模式切换月亮 / 太阳图标的显隐。

Tailwind 配置为 `darkMode: 'class'`（见 [01 章](./01-scaffolding.md)），所有 `dark:` 前缀样式都跟随这个类。

## 小结

UI 层只做「把状态渲染成 DOM、把按钮点击转成回调」，不持有业务状态。下一章看入口如何把信令、WebRTC、传输、UI 组装起来并绑定页面事件 → [11 章 · 入口编排与页面绑定](./11-frontend-main.md)。
