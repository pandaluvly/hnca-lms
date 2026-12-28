# Image cho `apps/web` (Next.js 16, app router).
#
# HAI GIAI ĐOẠN, KHÔNG PHẢI MỘT — khác `apps/api/Dockerfile` có chủ đích:
# `next build --output standalone` đã tự gom server + đúng phần `node_modules`
# thật sự chạm tới vào `.next/standalone`. Bê nguyên `node_modules` của pnpm
# workspace sang runtime là bê theo một rừng symlink trỏ ra `.pnpm/` ngoài
# thư mục — copy sang image khác là đứt link và crash lúc chạy, không phải
# lúc build. Nên runtime chỉ nhận `standalone` + `static` + `public`.
#
# ⚠️ `.next/standalone` KHÔNG chứa `.next/static` và `public/` — Next cố ý để
# ngoài vì hai thứ đó thường do CDN phục vụ. Ở đây không có CDN, nên phải copy
# tay. Quên là trang lên được nhưng **mất sạch CSS/JS**: HTML 200, giao diện vỡ,
# và mọi health check kiểu "trang chủ trả 200" vẫn XANH.
#
# `public/` được copy KHÔNG ĐIỀU KIỆN dù hôm nay nó rỗng (chỉ có `.gitkeep`).
# Bản đầu bỏ lệnh copy đó với lý do "chưa có file nào" — review độc lập bắt đúng
# (2026-09-08): hôm nay xanh, nhưng ngày ai thêm `public/logo.svg` thì image vẫn
# build XANH và ảnh 404 lúc chạy. Giữ COPY sẵn thì file mới tự lên tàu; và nếu
# ai xoá `public/` đi thì Docker COPY đỏ NGAY lúc build, không đợi tới prod.

FROM node:20-slim AS builder
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
# `packages/shared` PHẢI có mặt: `apps/web` khai nó là dependency workspace
# (mốc mở buổi `SESSION_RELEASE_LEAD_MINUTES` dùng chung với worker — nợ R-09,
# 2026-09-09). Thiếu dòng COPY này thì `pnpm install --filter @hnca/web...` đỏ
# ngay tại đây vì không tìm thấy package trong workspace. Cùng công thức đã
# chạy thật ở `apps/bot/Dockerfile` và `apps/worker/Dockerfile`.
COPY packages/shared ./packages/shared
COPY packages/assistant ./packages/assistant
COPY apps/web ./apps/web
RUN corepack enable && pnpm install --filter @hnca/web... --frozen-lockfile
# `@hnca/shared` publish qua `dist/` (bị .gitignore) -> build context KHÔNG có
# sẵn artifact, phải build ở đây TRƯỚC `next build`. Quên là `next build` đỏ
# với TS2307 "cannot find module" — cùng lỗi đã xảy ra thật với `@hnca/core`
# trên CI (xem ci.yml).
RUN pnpm --filter @hnca/shared build
RUN pnpm --filter @hnca/assistant build
WORKDIR /app/apps/web
# Số điện thoại hiện trên web (`lib/lien-he.ts`). Next nhúng `NEXT_PUBLIC_*` lúc build nên phải là build arg.
ARG NEXT_PUBLIC_SUPPORT_PHONE=
ENV NEXT_PUBLIC_SUPPORT_PHONE=$NEXT_PUBLIC_SUPPORT_PHONE
RUN pnpm build

FROM node:20-slim AS runner
# `curl` để `HEALTHCHECK` dưới đây gọi được; `node:20-slim` không có sẵn.
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
# Cổng 3100 — trùng `pnpm dev`/`pnpm start` của `apps/web/package.json` để môi
# trường local và prod không lệch nhau. `HOSTNAME=0.0.0.0`: mặc định của
# `server.js` trong standalone là localhost, nghe localhost trong container thì
# reverse proxy KHÔNG vào được (trang treo, log sạch — không có gì để đọc).
ENV PORT=3100 HOSTNAME=0.0.0.0

# Dấu vết bản build. ⚠️ CHƯA XÁC NHẬN Coolify có truyền `SOURCE_COMMIT` như
# build arg hay không — log deployment không phơi lệnh `docker build`
# (`KNOWN_ISSUES.md`). Nghiệm thu là `curl` health endpoint sau lần deploy kế:
# ra sha thật ⇒ có truyền; ra `unknown` ⇒ phải khai build variable trong Coolify.
# Default `unknown` chọn CÓ CHỦ ĐÍCH để LỘ RA sự đứt gãy đó thay vì im lặng.
# `ENV` (không chỉ `ARG`) là bắt buộc: `ARG` chỉ sống lúc build, phải nung vào
# image thì tiến trình lúc chạy mới đọc được.
ARG SOURCE_COMMIT=unknown
ENV SOURCE_COMMIT=$SOURCE_COMMIT

# `standalone` đã có sẵn cấu trúc thư mục workspace bên trong, nên copy từ gốc.
COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public

# Chạy bằng user không phải root — Next standalone không cần quyền ghi gì.
USER node

# Kiểm chính route `/web-health` (app/web-health/route.ts), KHÔNG kiểm `/`:
# trang chủ là client component, nó trả 200 kể cả khi API chết. Route này trả
# dấu nhận dạng `hnca-web` để phân biệt được ai đang trả lời.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/web-health" | grep -q '"hnca-web"' || exit 1

CMD ["node", "apps/web/server.js"]
