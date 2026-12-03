# 12 · 页面结构

## 目标

实现 `public/index.html`：页面骨架。包含顶部栏（GitHub 入口、主题切换）、首页视图（创建 / 加入房间两张卡片）、房间视图（房间信息与二维码、上传区、传输列表、离开按钮），以及全局提示容器。所有交互元素都带固定 `id`，供 [11 章](./11-frontend-main.md) 和 [10 章](./10-frontend-ui.md) 的 TypeScript 取用。

## 完整源码 `public/index.html`

```html
<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    <title>web-share-file · 跨设备临时传文件</title>
    <link rel="stylesheet" href="/assets/app.css" />
  </head>
  <body class="min-h-screen bg-gray-50 text-gray-900 dark:bg-gray-900 dark:text-gray-100">
    <div class="mx-auto max-w-3xl px-4 py-6">
      <!-- 顶部栏 -->
      <header class="mb-6 flex items-center justify-between">
        <div>
          <h1 class="text-xl font-bold tracking-tight">web-share-file</h1>
          <p class="text-sm text-gray-500 dark:text-gray-400">跨设备互传 · 临时房间 · 服务器不留存文件</p>
        </div>
        <div class="flex items-center gap-2">
          <a
            href="https://github.com/heidouya/web-share-file"
            target="_blank"
            rel="noopener noreferrer"
            title="GitHub 项目仓库"
            aria-label="访问 GitHub 项目仓库"
            class="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gray-300 hover:bg-gray-100 dark:border-gray-600 dark:hover:bg-gray-700"
          >
            <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
          </a>
          <button
            id="theme-toggle"
            title="切换深浅色主题"
            aria-label="切换深浅色主题"
            class="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gray-300 hover:bg-gray-100 dark:border-gray-600 dark:hover:bg-gray-700"
          >
            <svg id="icon-moon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.595.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z" />
            </svg>
            <svg id="icon-sun" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="hidden">
              <path d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.25 5.25M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z" />
            </svg>
          </button>
        </div>
      </header>

      <!-- 首页：创建 / 加入房间 -->
      <section id="view-landing" class="space-y-6">
        <div class="grid gap-4 sm:grid-cols-2">
          <!-- 创建房间 -->
          <div class="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 class="mb-3 font-semibold">创建房间</h2>
            <label class="mb-1 block text-sm text-gray-500 dark:text-gray-400">房间密码（可选）</label>
            <input id="create-password" type="password" placeholder="留空则无密码"
              class="mb-3 w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-700" />
            <button id="btn-create"
              class="w-full rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700">
              创建并获取二维码
            </button>
          </div>

          <!-- 加入房间 -->
          <div class="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 class="mb-3 font-semibold">加入房间</h2>
            <label class="mb-1 block text-sm text-gray-500 dark:text-gray-400">房间 ID</label>
            <input id="join-room-id" type="text" placeholder="例如 Ab3Xy9KpQ2"
              class="mb-3 w-full rounded-lg border border-gray-300 px-3 py-2 uppercase dark:border-gray-600 dark:bg-gray-700" />
            <label class="mb-1 block text-sm text-gray-500 dark:text-gray-400">房间密码（如有）</label>
            <input id="join-password" type="password"
              class="mb-3 w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-700" />
            <button id="btn-join"
              class="w-full rounded-lg bg-gray-800 px-4 py-2 font-medium text-white hover:bg-gray-900 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200">
              加入房间
            </button>
          </div>
        </div>
        <p id="landing-error" class="hidden text-sm text-red-500"></p>
      </section>

      <!-- 房间视图 -->
      <section id="view-room" class="hidden space-y-5">
        <!-- 房间信息 + 二维码（仅房主展示二维码） -->
        <div id="room-grid" class="grid gap-4 sm:grid-cols-2">
          <div class="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 class="mb-2 font-semibold">当前房间</h2>
            <p class="text-sm text-gray-500 dark:text-gray-400">房间 ID</p>
            <p id="room-id" class="mb-3 text-lg font-mono font-bold tracking-wider"></p>
            <p class="text-sm text-gray-500 dark:text-gray-400">在线设备</p>
            <ul id="peer-list" class="mt-1 space-y-1 text-sm"></ul>
          </div>
          <div id="qr-card" class="hidden rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 class="mb-2 font-semibold">手机扫码加入</h2>
            <div class="flex justify-center">
              <canvas id="qr-canvas" width="180" height="180"></canvas>
            </div>
          </div>
        </div>

        <!-- 上传区 -->
        <div id="dropzone"
          class="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-gray-300 bg-white p-8 text-center transition hover:border-blue-400 dark:border-gray-600 dark:bg-gray-800">
          <p class="font-medium">点击选择文件，或拖拽文件到此处</p>
          <p class="mt-1 text-sm text-gray-500 dark:text-gray-400" id="size-limit-hint"></p>
          <input id="file-input" type="file" multiple class="hidden" />
        </div>

        <!-- 传输列表：无记录时整块隐藏 -->
        <div id="transfer-section" class="hidden">
          <h2 class="mb-2 font-semibold">传输记录</h2>
          <ul id="transfer-list" class="space-y-3"></ul>
        </div>

        <div class="flex justify-center">
          <button id="btn-leave"
            class="w-44 rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-600 transition hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700">
            离开房间
          </button>
        </div>
      </section>
    </div>

    <!-- 全局提示 -->
    <div id="toast-root" class="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 space-y-2"></div>

    <script src="/assets/app.js"></script>
  </body>
</html>
```

## 元素 ID 与脚本对应关系

| ID | 用途 | 取用方 |
| --- | --- | --- |
| `view-landing` | 首页视图容器 | `ui.showView` |
| `view-room` | 房间视图容器 | `ui.showView` |
| `btn-create` / `create-password` | 创建房间按钮与密码输入 | `bindUi` |
| `btn-join` / `join-room-id` / `join-password` | 加入房间按钮与输入 | `bindUi` |
| `room-id` | 房间 ID 文本 | `handleMessage`（`joined`） |
| `peer-list` | 在线设备列表 | `ui.renderPeers` |
| `room-grid` / `qr-card` | 二维码卡片与栅格布局 | `applyRoomLayout` |
| `qr-canvas` | 二维码画布 | `ui.drawQr` |
| `dropzone` | 上传区（点击 / 拖拽） | `bindUi` |
| `file-input` | 隐藏的多选文件输入 | `bindUi` |
| `size-limit-hint` | 大小上限提示文案 | `loadConfig` |
| `transfer-section` / `transfer-list` | 传输记录整块与列表 | `ui.renderTransfers` |
| `btn-leave` | 离开房间按钮 | `bindUi` |
| `toast-root` | 全局提示槽位 | `ui.toast` |
| `theme-toggle` / `icon-moon` / `icon-sun` | 主题按钮与图标 | `ui.initThemeToggle` |

## 两个视图的显隐

- `view-landing` 默认显示；`view-room` 带 `hidden`。
- 加入成功后 `ui.showView('room')` 切换；离开时切回 `landing`。

## 房主二维码布局

`qr-card` 默认 `hidden`。加入成功后 `applyRoomLayout` 根据 `isHost`：

- 房主：显示二维码卡片，栅格切 `sm:grid-cols-2`；
- 非房主：隐藏卡片，栅格列数回退，只保留房间信息。

## 样式入口

`frontend/src/styles.css` 只放 Tailwind 指令和少量基础细节（见 [01 章](./01-scaffolding.md)）：

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

html {
  -webkit-tap-highlight-color: transparent;
}
```

编译产物 `app.css`、`app.js` 由构建命令生成到 `public/assets/`，HTML 末尾通过 `<script src="/assets/app.js">` 引入。

## 小结

前端六章至此完成：信令客户端 → WebRTC → 传输管理 → UI → 入口编排 → 页面结构。下一部分进入部署：先看 Docker 与 compose 编排 → [13 章 · Docker 与 docker-compose 部署](./13-deploy-docker.md)。
