# 15 · 易错点、兼容性与已知边界

## 目标

汇总实现过程中容易踩的坑、浏览器能力边界，以及 v1.0 刻意不做的取舍。复现项目时对照本章，可以避开常见的静默失败和状态误判。

## 1. 非安全上下文下 `crypto.randomUUID()` 可能缺失

`crypto.randomUUID()` 只在安全上下文（HTTPS 或 localhost）可用。局域网用 `http://局域网IP:3000` 访问时它可能是 `undefined`，直接调用会在选文件时静默抛错、没有任何提示。

处理方式（`transfer.ts` 的 `uid()`）：

```ts
function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`
}
```

先判断函数存在再调用，否则回退到时间戳 + 随机串。

## 2. WebRTC 可能不支持，需要回退中继

旧浏览器或受限环境可能没有 `RTCPeerConnection`。`webrtc.ts` 启动时检测 `webrtcSupported`，不支持时跳过建连；传输层通道选择在直连不可用且中继开启时回退 WebSocket 中继（见 [08 章](./08-frontend-webrtc.md)、[09 章](./09-frontend-transfer.md)）。

不要假设所有设备都能 P2P 直连，中继兜底是必需路径。

## 3. 大文件触发 `Trying to send too much data`

**现象**：几十 MB 的视频传输到一半失败，报 `OperationError: Trying to send too much data`。

**原因**：WebRTC 数据通道发送缓冲堆积超过浏览器上限，`send()` 抛错。仅用 `setTimeout(0)` 让出主线程不算背压，缓冲照样堆爆。

**处理**：发送前按 `bufferedAmount` 背压——超过高水位（4MB）就等 `bufferedamountlow` 降到低水位（1MB）再发下一片；通道关闭 / 出错也放行，避免等待悬挂（见 [08 章](./08-frontend-webrtc.md)）。

## 4. 中继二进制分片的归属

中继二进制帧不带来源 peer 和会话 ID。v1.0 约定：

- 收到 `start` 元信息时登记当前活动中继会话 `activeRelayTransferId`；
- 后续二进制分片归到这个会话；
- 直连分片则按 `peerId` 经 `incomingByPeer` 归属。

这是一对一中继的简化。多人同时走中继时会串会话，需要在二进制帧前加会话标识才能扩展（v1.0 不处理）。

## 5. 避免双向同时发起 WebRTC（glare）

两端同时 `createOffer` 会产生冲突。约定：**房间已有成员向新加入设备发起**，新设备只应答。后端广播 `peer-joined` 后，已有成员调 `connectTo` 发 offer；`connectTo` 内还判重，避免重复建连（见 [08 章](./08-frontend-webrtc.md)）。

## 6. 大小上限要双端校验

- **前端选文件预检**：超限文件在 `handleFiles` 直接跳过并提示，不进入传输；
- **接收侧 / 服务端二次校验**：收到 `meta` 时比较大小，超限记 `error`；中继 `start` 元信息在服务端也校验，防止超大文件拖垮中继内存（见 [05 章](./05-backend-signaling.md)、[09 章](./09-frontend-transfer.md)）。

只靠前端校验不可靠，绕过页面直接发请求时服务端必须兜底。

## 7. 「保存」对话框的结果网页无法感知

接收方点网页「保存」后触发浏览器下载，弹出的系统「另存为」对话框属于浏览器 / 操作系统。网页拿不到用户最终是保存还是取消、落到哪个路径。

因此：

- 收齐后停在 `received`（待保存），由用户显式点「保存 / 丢弃」；
- 记录里的「已保存」含义是「已发起下载」，不代表确认落盘；
- 想真正拿到保存 / 取消结果，需要 File System Access API（`showSaveFilePicker`），但仅 Chromium 系支持，v1.0 不引入。

## 8. 对象 URL 要及时释放

`URL.createObjectURL(blob)` 创建的 URL 不释放会占用内存：

- 保存后延迟 10 秒 `revokeObjectURL`，确保浏览器已开始下载；
- 丢弃 / 中止 / 收到对端 `abort` 时，若已创建 URL 立即释放；
- 接收 Blob 在丢弃后置空引用，帮助 GC（见 [09 章](./09-frontend-transfer.md)）。

## 9. 设备列表状态别用弹窗堆叠

设备加入、直连建立这类状态变化，用列表内联徽标（绿 / 橙 / 灰圆点 + 文案）展示；提示用单槽位 toast，新提示替换旧提示，避免多条弹窗同时堆叠（见 [10 章](./10-frontend-ui.md)）。

## 10. 浏览器兼容性

| 能力 | 说明 |
| --- | --- |
| WebRTC / RTCDataChannel | 桌面 Chrome / Edge / Firefox / Safari 较新版本；移动端 iOS Safari、Android Chrome 较新版本 |
| File API / Blob / ArrayBuffer | 现代浏览器均支持 |
| WebSocket | 全现代浏览器支持 |
| File System Access API | 仅 Chromium 系，v1.0 未使用 |
| 旧版本（如 IE） | 不支持 |

## 11. v1.0 明确不做的范围

复现时不要在当前版本寻找以下能力，它们属于后续迭代：

- 断点续传、分片重传；
- 文件夹批量上传、保留目录结构；
- 用户注册登录、持久化文件存储；
- 复杂权限、分享有效期自定义；
- 内置 TURN 服务器（只填外部公共 / 自建 TURN）。

## 12. 已知简化与后续扩展点

- **中继一对一**：二进制帧无会话标识，多人并发中继需要补标识。
- **内存状态**：房间、设备、传输记录全在内存，重启清空；要多实例部署需引入外部存储 / 信令状态同步。
- **无重传**：分片丢失或通道中断后需重新发送整份文件。
- **TURN 外置**：公网严格 NAT 环境下直连成功率依赖外部 TURN 配置。

---

回到教程总览：[`docs/README.md`](./README.md)。项目背景、部署命令与风险提示另见仓库根目录 [README.md](../README.md)。
