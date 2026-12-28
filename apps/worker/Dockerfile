FROM node:20-slim
# `ffmpeg` (kèm `ffprobe`): job `zoom_video_cat` đo và cắt MP4 buổi học (`-c copy`, migration 081).
RUN apt-get update && apt-get install -y --no-install-recommends curl ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/core ./packages/core
# `@hnca/shared` thêm 2026-08-31 (redactSensitiveFields cho beforeSend GlitchTip).
# Thiếu 2 dòng này thì image build đỏ với TS2307 — cùng lỗi `@hnca/core` đã
# gặp thật ở Phase 2, và local KHÔNG bao giờ thấy vì `dist/` đã có sẵn.
COPY packages/shared ./packages/shared
# `@hnca/telegram-gateway` thêm 2026-09-01 (Task 1 Phase 3A)
COPY packages/telegram-gateway ./packages/telegram-gateway
# `@hnca/zoom-client` (job đồng bộ meeting Zoom). Cùng lý do với hai gói trên: publish qua `dist/` bị
# .gitignore nên image phải COPY rồi build, thiếu thì image build đỏ với TS2307.
COPY packages/zoom-client ./packages/zoom-client
COPY apps/worker ./apps/worker
RUN corepack enable && pnpm install --filter @hnca/worker... --filter @hnca/telegram-gateway... --frozen-lockfile
RUN pnpm --filter @hnca/core build
RUN pnpm --filter @hnca/shared build
RUN pnpm --filter @hnca/telegram-gateway build
RUN pnpm --filter @hnca/zoom-client build
# Dấu vết bản build. ⚠️ CHƯA XÁC NHẬN Coolify có truyền `SOURCE_COMMIT` như
# build arg hay không — log deployment không phơi lệnh `docker build`
# (`KNOWN_ISSUES.md`). Nghiệm thu là `curl` health endpoint sau lần deploy kế:
# ra sha thật ⇒ có truyền; ra `unknown` ⇒ phải khai build variable trong Coolify.
# Default `unknown` chọn CÓ CHỦ ĐÍCH để LỘ RA sự đứt gãy đó thay vì im lặng.
# `ENV` (không chỉ `ARG`) là bắt buộc: `ARG` chỉ sống lúc build, phải nung vào
# image thì tiến trình lúc chạy mới đọc được.
ARG SOURCE_COMMIT=unknown
ENV SOURCE_COMMIT=$SOURCE_COMMIT

WORKDIR /app/apps/worker
RUN pnpm build
# Chạy bằng user `node` có sẵn trong image node, không chạy root. App chỉ đọc file trong `/app`;
# file tạm ghi vào `os.tmpdir()` (`/tmp`, ai cũng ghi được).
USER node
CMD ["node", "dist/main.js"]
