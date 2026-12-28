FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/shared ./packages/shared
COPY packages/assistant ./packages/assistant
COPY packages/zoom-client ./packages/zoom-client
COPY apps/api ./apps/api
RUN corepack enable && pnpm install --filter @hnca/api... --frozen-lockfile
# `@hnca/shared` publish qua `dist/` (package.json main/types trỏ `./dist/*`), mà `dist/` bị
# .gitignore -> image KHÔNG có sẵn build artifact. Phải build TRƯỚC khi build `apps/api`, nếu
# không `require("@hnca/shared")` lúc runtime sẽ nạp thẳng file `.ts` thô và crash
# (`.ai/PLAN-audit-trail-phase3c.md` §0.11/§5 #A — cùng loại sự cố đã xảy ra thật với
# `@hnca/core`/`apps/worker`).
RUN pnpm --filter @hnca/shared build
# `@hnca/assistant` — `apps/api` (`AssistantModule`) import runtime thật `buildSystemPrompt`/
# copy lỗi trợ lý và prompt dùng chung từ đây. Cùng lý do build-trước-dist với `@hnca/shared` ở trên.
RUN pnpm --filter @hnca/assistant build
# `@hnca/zoom-client` — `apps/api` (`ZoomHostModule`) gọi Zoom bằng `ZoomClient`; cùng lý do build-trước-dist.
RUN pnpm --filter @hnca/zoom-client build
WORKDIR /app/apps/api
RUN pnpm prisma:generate
RUN pnpm build
# Chạy bằng user `node` có sẵn trong image node, không chạy root. App chỉ đọc file trong `/app`;
# file tạm ghi vào `os.tmpdir()` (`/tmp`, ai cũng ghi được).
USER node
CMD ["node", "dist/main.js"]
