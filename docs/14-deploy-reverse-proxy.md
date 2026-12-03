# 14 · 反向代理 HTTPS 与 WebSocket

## 目标

公网暴露时，在应用前面挂反向代理提供 HTTPS，并正确转发 WebSocket 升级请求。本章给出 Caddy 和 Nginx 两套配置，说明 WebSocket 代理的关键头和 HTTPS 的必要性。

## 为什么公网必须走 HTTPS

浏览器只在「安全上下文」（`https://` 或 `localhost`）下开放部分能力：

- WebRTC 相关 API 在受限上下文可能不可用；
- `crypto.randomUUID()` 可能为 `undefined`（代码已做降级，但能力仍受影响）；
- 文件选择、对象 URL 等行为也可能被限制。

因此公网部署不要直接把 HTTP 端口暴露给用户，应由反向代理终止 TLS，再回源到应用的 `3000` 端口。

## WebSocket 代理的关键点

`/ws` 是 WebSocket 端点，反向代理必须：

1. 允许 HTTP 升级（`Upgrade` 头）；
2. 设置 `Connection: upgrade`；
3. 透传原始协议 / 主机信息（`Host`、`X-Forwarded-*`）。

缺了升级头，WebSocket 握手会失败，表现为一直连接中或反复断开。

## Caddy（自动 HTTPS）

Caddy 自动申请并续期 TLS 证书，同时原生支持 WebSocket 升级：

```caddyfile
share.example.com {
    reverse_proxy localhost:3000
}
```

`reverse_proxy` 会自动处理 WebSocket 升级，无需额外配置。把 `share.example.com` 换成你的域名，并确认 DNS 解析到服务器、防火墙放行 443。

## Nginx

```nginx
server {
    listen 443 ssl;
    server_name share.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key  /path/to/privkey.pem;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

要点说明：

- `proxy_http_version 1.1`：WebSocket 需要 HTTP/1.1。
- `Upgrade`：把客户端的升级头透传给后端。
- `Connection "upgrade"`：告知后端连接要切换协议。
- `X-Forwarded-Proto`：让后端知道原始请求是 HTTPS。

### HTTP → HTTPS 跳转（可选）

```nginx
server {
    listen 80;
    server_name share.example.com;
    return 301 https://$host$request_uri;
}
```

## CORS 与同源

本应用前端页面和接口由同一后端提供，默认同源访问，不需要放开跨域。

- 未配置 `CORS_ORIGIN`：后端 `origin: false`，关闭跨域（见 [06 章](./06-backend-entry.md)）。
- 只有当前后端分域部署（前端静态站在另一个域名）时，才需要把前端来源填进 `CORS_ORIGIN`，多个来源逗号分隔。
- 公网部署不要留无限制跨域（不要用 `*` 放行凭证类请求）。

## 代理后的端口与协议

- 应用内部仍监听 `3000`；对外由反代监听 `443`。
- 前端用 `location.host` 拼接 `ws/wss`（见 [07 章](./07-frontend-signaling.md)），页面是 HTTPS 时自动走 `wss://`，反代把 `wss` 升级请求转给后端 `ws`，链路成立。

## 排查清单

连不上时按顺序检查：

1. 域名 DNS 是否解析到服务器；
2. 443 / 80 端口是否放行；
3. 证书路径和有效期是否正确；
4. Nginx 是否带上 `Upgrade` / `Connection` 头；
5. 后端容器 / 进程是否在 `3000` 正常监听（`/api/health` 可探活）；
6. 浏览器控制台是否有 WebSocket 握手失败或混合内容报错（HTTPS 页面不能连 `ws://`）。

## 小结

部署层完成：容器编排见 [13 章](./13-deploy-docker.md)，反代与 HTTPS 见本章。最后一章汇总开发中踩过的坑、浏览器兼容性和已知边界 → [15 章 · 易错点、兼容性与已知边界](./15-pitfalls.md)。
