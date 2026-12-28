# apps/zalo-bot — webhook receiver Zalo Bot
#
# `@hnca/assistant/copy` chứa copy hiển thị dùng chung với web, nên image phải build package
# này trước khi biên dịch bot.
#
# `curl` cài để Coolify/Kuma health-check được `/health` (cùng lý do worker).
FROM node:20-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Lockfile + workspace manifest trước để tận dụng layer cache
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/assistant ./packages/assistant
COPY apps/zalo-bot ./apps/zalo-bot

# `--frozen-lockfile`: lockfile lệch là DỪNG, không tự sửa âm thầm.
RUN corepack enable && pnpm install --filter @hnca/zalo-bot... --frozen-lockfile
RUN pnpm --filter @hnca/assistant build

WORKDIR /app/apps/zalo-bot
RUN pnpm build

# App tự đọc PORT (mặc định 3000). Health: GET /health | /healthz | /readyz
# Chạy bằng user `node` có sẵn trong image node, không chạy root. App chỉ đọc file trong `/app`;
# file tạm ghi vào `os.tmpdir()` (`/tmp`, ai cũng ghi được).
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
