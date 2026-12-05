# 一键启动：构建 React 应用并用 nginx 托管静态产物
# 构建上下文为项目根目录
FROM node:22-alpine AS build

WORKDIR /app

# 使用国内镜像源（与任务环境一致；如在其他网络可覆盖 NPM_REGISTRY）
ARG NPM_REGISTRY=https://registry.npmmirror.com
COPY package.json package-lock.json* ./
RUN npm config set registry ${NPM_REGISTRY} && \
    npm install --include=dev --no-audit --no-fund

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY scripts ./scripts
COPY test ./test

RUN npm run build

FROM nginx:1.27-alpine AS serve

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
