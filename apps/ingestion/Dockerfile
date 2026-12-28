# hnca-ingestion — tiến trình Coolify chạy lặp `run-loop.ts` (docs/spec/09. SPEC-deployment.md §4.3).
# Build context = root repo: `docker build -f apps/ingestion/Dockerfile .`
FROM node:22-bookworm-slim

# Binary ngoài mà code gọi qua execFile:
# - soffice (template-normalizer.ts): Word/Excel → PDF ⇒ writer + calc bản không GUI.
# - ffmpeg/ffprobe (youtube-audio.ts): cắt audio, đo thời lượng; yt-dlp cũng dùng ffmpeg để trích audio.
# - yt-dlp (youtube-audio.ts): bản standalone từ GitHub release, không cần Python. Gói Debian quá cũ
#   so với thay đổi phía YouTube. Ghim phiên bản bằng build arg YTDLP_VERSION khi cần tái lập.
ARG TARGETARCH
ARG YTDLP_VERSION=latest
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
     ca-certificates curl ffmpeg libreoffice-writer-nogui libreoffice-calc-nogui fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/* \
  && case "$TARGETARCH" in arm64) ytdlp_asset=yt-dlp_linux_aarch64 ;; *) ytdlp_asset=yt-dlp_linux ;; esac \
  && if [ "$YTDLP_VERSION" = "latest" ]; then ytdlp_path=latest/download; else ytdlp_path="download/$YTDLP_VERSION"; fi \
  && curl -fsSL -o /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/$ytdlp_path/$ytdlp_asset" \
  && chmod 0755 /usr/local/bin/yt-dlp

WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/ingestion ./apps/ingestion
RUN corepack enable && pnpm install --filter @hnca/ingestion... --frozen-lockfile

ARG SOURCE_COMMIT=unknown
ENV SOURCE_COMMIT=$SOURCE_COMMIT

WORKDIR /app/apps/ingestion
RUN pnpm build

# Scratch dir và HOME (LibreOffice ghi profile vào HOME) phải ghi được bởi user không phải root.
ENV NODE_ENV=production \
    INGESTION_SCRATCH_DIR=/tmp/ingestion-scratch \
    HOME=/home/node
USER node
CMD ["node", "dist/run-loop.js"]
