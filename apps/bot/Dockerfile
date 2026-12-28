FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/shared ./packages/shared
COPY packages/assistant ./packages/assistant
COPY apps/bot ./apps/bot
RUN corepack enable && pnpm install --filter @hnca/bot... --frozen-lockfile
# `@hnca/assistant` publish qua `dist/` (package.json exports trỏ `./dist/*`), mà `dist/` bị
# .gitignore -> image KHÔNG có sẵn build artifact. `apps/bot/src/agent.ts` import runtime thật
# từ đây (persona + error copy); thiếu bước build này, `pnpm build` (tsc) của bot lỗi TS2307
# (module not found) vì `exports` trỏ vào `dist/` chưa tồn tại (cùng lớp sự cố với
# `@hnca/shared` ở `apps/api/Dockerfile`).
RUN pnpm --filter @hnca/assistant build
WORKDIR /app/apps/bot
RUN pnpm build
# Chạy bằng user `node` có sẵn trong image node, không chạy root. App chỉ đọc file trong `/app`;
# file tạm ghi vào `os.tmpdir()` (`/tmp`, ai cũng ghi được).
USER node
CMD ["node", "dist/bot.js"]
