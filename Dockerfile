# ---- 构建阶段：安装全部依赖并编译服务端 / 前端 ----
FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
# 编译服务端 TS、打包前端 TS 与 Tailwind CSS
RUN npm run build

# ---- 运行阶段：仅保留生产依赖与编译产物 ----
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public

EXPOSE 3000
# 端口 / TTL / 中继 / TURN 等均通过环境变量覆盖
CMD ["node", "dist/server/index.js"]
