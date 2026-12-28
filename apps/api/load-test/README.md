# LOAD-RAG-01 — Runbook đo tải RAG

`docs/spec/10. SPEC-testing.md §8`. Chạy trên máy có Docker và đường vào Qdrant
(Qdrant cục bộ, hoặc Qdrant của máy chủ qua tunnel do người vận hành mở).

**AN TOÀN — đọc trước khi chạy:**
- `DATABASE_URL` CHỈ trỏ `hnca_test` (hoặc DB test cục bộ khác) — KHÔNG BAO
  GIỜ trỏ DB `hnca` production (RULES §E8 🔴).
- Qdrant: script chỉ **search** (read-only), không ghi gì — an toàn dùng
  thẳng collection `curriculum_chunks` thật kể cả khi nó đang rỗng (không để
  lại rác dù trỏ Qdrant thật qua tunnel).
- Seed Postgres tự dọn qua marker cố định (`db/rag-load-test-seed.mjs
  cleanup`) — LUÔN chạy cleanup sau khi xong, kể cả khi script lỗi giữa
  chừng.
- `EMBEDDING_CLIENT` bị mock (`fake-embedding.client.ts`) — **không gọi
  Gemini thật, 0 chi phí**. Giới hạn: số đo KHÔNG phản ánh latency Gemini
  thật dưới tải, chỉ đo phần app (Postgres permission-check + Qdrant search
  thật).
- `db/rag-load-test-seed.mjs` và `load-test/bootstrap.ts` đều có guard cứng
  chặn chạy nếu `DATABASE_URL` trỏ đúng tên DB `hnca` (production) hoặc tên
  DB không chứa "test" — fail-closed, không chỉ cảnh báo bằng comment.

**Trước khi commit/push:** bước 0 dưới đây chạy `pnpm install` sẽ tự cập
nhật `pnpm-lock.yaml` (thêm `autocannon`/`@types/autocannon`/`tsx` mới) —
PHẢI `git add pnpm-lock.yaml` cùng lúc, nếu không CI `pnpm install
--frozen-lockfile` (`.github/workflows/ci.yml`) sẽ fail.

## 0. Cài đặt

```bash
cd <thư mục repo hnca>
pnpm install   # kéo autocannon + tsx mới thêm vào apps/api/package.json
```

## 1. Chuẩn bị Postgres test

Nếu chưa có `hnca_test` chạy sẵn cục bộ, cách nhanh nhất (khớp đúng recipe
CI đang dùng, xem `.github/workflows/ci.yml`):

```bash
docker run --rm -d --name hnca-loadtest-pg \
  -e POSTGRES_DB=hnca_test -e POSTGRES_PASSWORD=postgres \
  -p 5433:5432 postgres:16-alpine

export DATABASE_URL="postgresql://postgres:postgres@localhost:5433/hnca_test"
node db/run-migrations.mjs
```

Dùng port **5433** (không phải 5432 mặc định của Postgres) để tránh đụng
Postgres khác đang chạy trên máy. Kiểm tra trước bằng `lsof -nP -iTCP:5432 -sTCP:LISTEN`;
nếu 5432 rảnh thật thì dùng port nào cũng được, chỉ cần `DATABASE_URL` khớp.
Nếu đã có Postgres test khác đang chạy, dùng `DATABASE_URL` đó, chỉ
cần chắc chắn KHÔNG PHẢI DB production.

## 2. Trỏ tới Qdrant

Dùng một Qdrant cục bộ (`docker run --rm -d -p 6333:6333 qdrant/qdrant`), hoặc
Qdrant của máy chủ qua một SSH tunnel tới cổng 6333 của container. Qdrant trong
Docker thường không publish cổng ra host, nên tunnel phải trỏ vào IP nội bộ của
container (lấy bằng `docker inspect <container-qdrant> --format
'{{json .NetworkSettings.Networks}}'` trên máy chủ).

```bash
export QDRANT_URL="http://localhost:6333"
export QDRANT_API_KEY="<API key của Qdrant đang dùng; để trống nếu Qdrant cục bộ không bật key>"
```

Không lấy key bằng cách dump biến môi trường của container. Key đã đi qua chat
hay ghi chú thì rotate lại sau khi đo.

## 3. Seed dữ liệu tối thiểu

```bash
node db/rag-load-test-seed.mjs seed   # DATABASE_URL đã export ở bước 1
```

Script in ra 3 giá trị — **giữ lại dùng ở bước 5**:
```
LOAD_TEST_TELEGRAM_USER_ID=999000000001
LOAD_TEST_TELEGRAM_CHAT_ID=999000000001
LOAD_TEST_COHORT_ID=<id thật, khác mỗi lần seed>
```

## 4. Terminal A — khởi động `hnca-api` (load-test bootstrap)

```bash
cd <thư mục repo hnca>/apps/api
export DATABASE_URL="postgresql://postgres:postgres@localhost:5433/hnca_test"
export QDRANT_URL="http://localhost:6333"
export QDRANT_API_KEY="<API key của Qdrant, như bước 2>"
export PORT=3099
export BETTER_AUTH_SECRET="load-test-fake-better-auth-secret-min32-characters"
export BETTER_AUTH_URL="http://localhost:3099"
export GOOGLE_CLIENT_ID="load-test-fake-google-client-id"
export GOOGLE_CLIENT_SECRET="load-test-fake-google-client-secret"
export BOT_SERVICE_SECRET="load-test-rag-01-bot-service-secret-min16"
export R2_ACCESS_KEY_ID="load-test-fake"
export R2_SECRET_ACCESS_KEY="load-test-fake"
export R2_ENDPOINT="https://r2.load-test-fake.invalid"
export R2_BUCKET_NAME="load-test-fake-bucket"
export GEMINI_API_KEY="load-test-fake-unused-embedding-client-mocked"

pnpm --filter @hnca/api load-test:bootstrap
```

Dùng **PORT=3099** (không phải 3001) — kiểm tra trước bằng `lsof -nP
-iTCP:3001 -sTCP:LISTEN`, vì một hnca-api khác (dev
instance) có thể đang chạy sẵn trên 3001; TUYỆT ĐỐI KHÔNG kill process đó,
chỉ đổi port cho load-test bootstrap.

Chờ tới khi thấy log `[LOAD-TEST ONLY ...] hnca-api (load-test bootstrap)
listening on :3099` — giữ terminal này chạy nền, KHÔNG Ctrl+C tới khi xong
bước 5.

`GEMINI_API_KEY`/`R2_*` chỉ cần ĐÚNG FORMAT để qua `validateEnv()` lúc boot —
route RAG không chạm R2, và `EMBEDDING_CLIENT` đã bị mock nên không gọi
Gemini thật (cùng cách `ci.yml` dùng giá trị giả cho `CHAOS-DB-01`).

## 5. Terminal B — chạy autocannon 4 bậc

```bash
cd <thư mục repo hnca>/apps/api
export LOAD_TEST_BASE_URL="http://localhost:3099"
export LOAD_TEST_BOT_SERVICE_SECRET="load-test-rag-01-bot-service-secret-min16"   # PHẢI khớp bước 4
export LOAD_TEST_TELEGRAM_USER_ID="999000000001"    # từ bước 3
export LOAD_TEST_TELEGRAM_CHAT_ID="999000000001"    # từ bước 3
export LOAD_TEST_COHORT_ID="<id in ra ở bước 3>"

pnpm --filter @hnca/api load-test:run
```

Script tự chạy tuần tự N=10→50→100→1000 (10s/bậc), in RPS/latency/lỗi mỗi
bậc. Giữ lại toàn bộ output để cập nhật baseline ở `docs/spec/10. SPEC-testing.md §8`.

## 6. Dọn dẹp (BẮT BUỘC, kể cả khi lỗi giữa chừng)

```bash
# Terminal A: Ctrl+C dừng hnca-api load-test bootstrap
# Terminal B: (đã tự thoát sau bậc cuối)

cd <thư mục repo hnca>
node db/rag-load-test-seed.mjs cleanup   # DATABASE_URL vẫn export từ bước 1

docker stop hnca-loadtest-pg   # nếu dùng Postgres tạm ở bước 1
# đóng SSH tunnel Qdrant nếu có mở (bước 2)
```

## Giới hạn đã biết (ghi cả vào spec §8)

1. `EMBEDDING_CLIENT` mock — không đo được latency Gemini thật dưới tải, chỉ
   đo phần app (Postgres 2 bước permission-check + Qdrant search thật qua
   tunnel).
2. Qdrant qua SSH tunnel thêm 1 lớp network không có trong production thật
   (2 container cùng VPS, không qua tunnel) — số latency đo được ở đây cao
   hơn thực tế sản xuất một chút.
3. Collection `curriculum_chunks` hiện đang rỗng (đã dọn sau B18) — mọi
   request trả `results: []`, không ảnh hưởng số đo throughput/latency
   round-trip nhưng không kiểm tra được hiệu năng khi Qdrant có nhiều điểm
   dữ liệu thật.
4. `hnca-api` chạy qua `ts-node` (dev runtime, KHÔNG PHẢI `nest build` +
   `node dist/main.js` như production), 1 process đơn không cluster — có
   overhead không tồn tại trong production thật.

## Kết quả baseline THẬT (2026-08-24)

Đã chạy xong 4/4 bậc — xem bảng đầy đủ + diễn giải ở
`docs/spec/10. SPEC-testing.md §8`. Tóm tắt: N=10 khoẻ (avg 1.46s), N=50 latency
tăng gấp 3.5 lần dù RPS không đổi (nghẽn thật), N=100 65% request
timeout/error, N=1000 sụp hoàn toàn (100% timeout). Root cause CHƯA điều
tra (ngoài scope v1) — nghi vấn: Prisma connection pool, giới hạn HTTP
client Qdrant, hoặc bản chất `ts-node` đơn-process.
