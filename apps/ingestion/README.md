# @hnca/ingestion

Tiến trình offline nạp nội dung khóa học (slide/PDF/template_file + video
transcript) vào Qdrant collection `curriculum_chunks`, phục vụ `API-BOT-24`
(RAG query, `docs/spec/07. SPEC-rag.md`). Đây **KHÔNG** phải route `hnca-api` —
chạy tay hoặc qua cron/scheduled job riêng, không phải HTTP server.

> **Đổi hạ tầng vector store 2026-08-22: LanceDB → Qdrant** (§13 Q6
> SPEC-rag mở lại — xem `TECHNICAL_NOTES.md` cùng ngày). LanceDB là
> embedded/file-based (như SQLite) — `apps/ingestion` (ghi) và `hnca-api`
> (đọc) phải share ĐÚNG CÙNG 1 filesystem, không khả thi khi 2 tiến trình
> chạy 2 container Coolify riêng biệt (không có cơ chế share Docker volume
> chắc chắn giữa 2 Application resource). Qdrant là server thật qua HTTP —
> cả 2 bên chỉ cần trỏ cùng `QDRANT_URL`. **Toàn bộ nội dung phần
> "Review độc lập" và "Giới hạn đã biết" bên dưới nói về bản LanceDB CŨ**
> (`lancedb-writer.ts`, đã ngưng dùng) — bản Qdrant (`qdrant-writer.ts`)
> là code MỚI, CHƯA qua review_diff độc lập, cần 1 vòng review riêng trước
> khi commit.

## Chạy thử (dev / thủ công)

```bash
# pnpm install chạy ở ROOT REPO (pnpm workspace — cùng lệnh cũng cập nhật
# pnpm-lock.yaml cho apps/ingestion, xem mục "BẮT BUỘC" bên dưới), không
# phải trong apps/ingestion/.
pnpm install   # chạy ở thư mục gốc của repo

cd apps/ingestion
cp .env.example .env   # điền giá trị thật, KHÔNG commit .env
pnpm run               # chạy 1 lần, quét toàn bộ curriculum published rồi thoát
```

`pnpm run` = `tsx src/run-ingestion.ts` — không cần build trước lúc dev.
Build/production: `pnpm build && pnpm start`.

## Chạy lặp trên Coolify (`hnca-ingestion`)

`src/run-loop.ts` gọi đúng `runIngestionOnce` của CLI, nghỉ `INGESTION_INTERVAL_SECONDS` (mặc định 600), lặp mãi.
Lượt lỗi chỉ log tên lỗi rồi chạy tiếp; hai lượt không chồng nhau; SIGTERM ⇒ dừng sau lượt đang chạy.

```bash
pnpm --filter @hnca/ingestion run:loop     # dev, tsx
pnpm --filter @hnca/ingestion start:loop   # sau build: node dist/run-loop.js
docker build -f apps/ingestion/Dockerfile .  # từ root repo
```

Image: `apps/ingestion/Dockerfile` (build context = root repo), chạy user `node`, có sẵn `soffice`, `ffmpeg`/`ffprobe`, `yt-dlp`.
Cấu hình app Coolify và danh sách env: `docs/spec/09. SPEC-deployment.md` §4.3.

Heartbeat: khai `KUMA_PUSH_URL` (Kuma Push monitor). Sau mỗi lượt sạch gọi GET `…?status=up&msg=OK`; lượt lỗi không đẩy để
Kuma tự báo down. **Cửa sổ chờ của push monitor phải ≥ 2 × nhịp** (nhịp = `INGESTION_INTERVAL_SECONDS` + thời lượng lượt),
với mặc định 600 giây đặt ít nhất 1.800 giây.

## Yêu cầu hệ thống (binary ngoài, không phải npm package)

- `yt-dlp` — tải audio từ YouTube (`brew install yt-dlp` trên macOS).
- `ffmpeg` + `ffprobe` — cắt file audio >25MB, đo thời lượng thật.
- `soffice` (LibreOffice) — chuẩn hoá `template_file` (Word/Excel) về PDF.
- **Qdrant** — server vector store thật, deploy qua Coolify (project `hnca`,
  network `coolify` nội bộ) TRƯỚC khi chạy ingestion. Xem
  `docs/qdrant-coolify-setup.md` (nếu đã tạo) hoặc `KNOWN_ISSUES.md`.

Thiếu 1 trong 3 binary media trên KHÔNG làm crash toàn bộ script — chỉ lesson/
resource liên quan bị log lỗi và bỏ qua (batch tiếp tục các lesson khác), trừ
`yt-dlp`/`ffmpeg` cho video (bắt buộc nếu lesson có `video_id`). Qdrant không
tới được thì TOÀN BỘ batch fail (không có fallback — đây là nơi ghi dữ liệu
duy nhất).

## Kiến trúc

```
run-ingestion.ts          Entrypoint CLI — chạy một lượt rồi thoát
run-loop.ts               Entrypoint Coolify — lặp lượt + heartbeat Kuma (ingestion-loop.ts, kuma-push.ts)
ingestion-run.ts          Một lượt: quét published curriculum, gọi 2 nhánh dưới, pha tài liệu kho, dọn orphan
├── knowledge-phase.ts     Pha tài liệu kho: đồng bộ bài nguồn repo → nạp tài liệu chưa nạp → gỡ bản cũ
│   ├── repo-sync.ts           Đọc KHO_REPO_DIR (tuỳ chọn), thêm/xoá mềm dòng nguon='repo' qua kho_repo_them/kho_repo_xoa_mem
│   └── ingest-knowledge-document.ts  Tài liệu tải lên đọc R2; bài nguồn repo đọc noi_dung (không gọi R2)
├── ingest-resource.ts     Nhánh slide_pdf/template_file
│   ├── r2-downloader.ts       Tải bytes thật từ R2 (khác apps/api — chỉ ký URL)
│   ├── template-normalizer.ts Word/Excel → PDF qua LibreOffice headless (§13 Q3)
│   ├── pdf-extractor.ts       Trích text theo trang (pdf-parse + pagerender hook)
│   └── text-chunker.ts        Gộp/cắt trang thành chunk 200-500 từ
├── ingest-video.ts        Nhánh video transcript
│   ├── video-transcriber.ts   Orchestrate: tải audio → cắt → Whisper → cộng offset
│   │   ├── youtube-audio.ts       yt-dlp + ffmpeg + ffprobe
│   │   └── whisper.client.ts      Gọi Whisper API (whisper-1, verbose_json)
│   └── video-chunker.ts       Cửa sổ 90s/overlap 15s
├── gemini-embedding.client.ts  Embed document (RETRIEVAL_DOCUMENT) — bản song sinh apps/api (RETRIEVAL_QUERY)
├── content-hash.ts         SHA-256 mỗi chunk — idempotent re-ingest
├── qdrant-writer.ts         GHI DUY NHẤT vào collection curriculum_chunks (apps/api chỉ đọc) — đổi từ lancedb-writer.ts 2026-08-22
└── db.ts                   Postgres qua role hnca_ingestion_user: đọc giáo trình/tài liệu, chỉ ghi trạng thái nạp (raw `pg`)
```

## Thư mục bài nạp thẳng (tuỳ chọn, `KHO_REPO_DIR`)

Bài của Bé Thông đến từ Thư viện (bài viết đã đăng) và trang quản trị tài liệu. Ngoài ra có thể chỉ một thư mục bài Markdown
qua `KHO_REPO_DIR`: bài khớp `^[A-Z][0-9]+[A-Z]?-.*\.md$` được nạp thẳng vào kho. Image không chép sẵn thư mục bài nào;
muốn dùng thì gắn thư mục vào container rồi đặt `KHO_REPO_DIR`. Không đặt ⇒ log `repo_sync tat`, bỏ bước đồng bộ, dòng
`nguon='repo'` đang có giữ nguyên. Có đặt thì mỗi lượt, trước vòng nạp, `syncRepoKnowledge`:

1. đọc thư mục; tiêu đề = dòng `# ` đầu tiên (≤ 200 ký tự);
2. bài chưa có dòng sống cùng `(repo_path, sha256)` ⇒ `lop_hoc.kho_repo_them` (dòng `nguon='repo'`, `pending`, toàn văn ở `noi_dung`);
3. bài bị bỏ khỏi thư mục ⇒ `lop_hoc.kho_repo_xoa_mem`.

Vòng nạp sẵn có nạp dòng `pending` (đọc `noi_dung`, không gọi R2). Sau vòng nạp, bản cũ của bài đổi nội dung chỉ bị xoá mềm khi bản mới
đã `ingested`; bản mới `failed` ⇒ giữ bản cũ, lượt sau thử lại.

- Thư mục không đọc được hoặc không có bài nào khớp mẫu ⇒ lỗi lượt (Kuma không nhận heartbeat), KHÔNG thêm, KHÔNG xoá gì.
- Bài không có dòng `# ` ⇒ lỗi riêng bài đó; bản đang sống của nó giữ nguyên.
- Một tiến trình đồng bộ một lúc: khoá advisory phiên; không lấy được khoá ⇒ bỏ qua bước đồng bộ lượt đó (không tính lỗi).
- Role `hnca_ingestion_user` không INSERT/UPDATE(deleted_at) trên bảng; chỉ EXECUTE hai hàm của migration 075. Dòng `upload` không bao giờ bị đụng.
- Log chỉ có enum cố định, số đếm, tên tệp và mã lỗi Postgres; không in nội dung bài (`repo_sync them=… thay=… go=… giu=… loi=…`).
- Test: `repo-sync.integration.spec.ts` chạy trên Postgres thật bằng role
  `hnca_ingestion_user` (cần `DATABASE_URL` của DB test đã chạy migration; thiếu thì THROW, không skip; CI job `ingestion` có Postgres).

## Idempotency (`docs/spec/07. SPEC-rag.md` §4)

Mỗi lần chạy, với mỗi `lesson_resources`/video của 1 lesson:
1. Trích + chunk nội dung mới, tính `content_hash` từng chunk.
2. So với chunk hiện có trong LanceDB (theo `resource_id`/`lesson_id`).
3. Tập hash giống hệt (cùng số lượng, cùng nội dung) → **skip toàn bộ**,
   không gọi lại Gemini, không ghi LanceDB.
4. Tập hash khác → **xoá** toàn bộ chunk cũ, **insert** chunk mới. Chunk có
   hash TRÙNG với chunk cũ (nội dung không đổi dù thứ tự/số lượng chunk khác
   đổi vì phần khác trong tài liệu) **tái dùng vector đã embed cũ**, không
   gọi lại Gemini cho riêng chunk đó — tiết kiệm chi phí embedding.

Sau khi quét hết mọi lesson, script dọn **orphan chunk** — nguồn
(`lesson_resources`/`lessons`) đã bị xoá hẳn khỏi Postgres nhưng còn sót
chunk trong LanceDB.

## Đường đi sang `apps/worker` (khi được dựng thật)

`docs/spec/07. SPEC-rag.md` §10 chốt cơ chế trigger = **scheduled diff-scan qua
worker cron nội bộ** (tái dùng pattern 12 scheduled job advisory-lock của
`05. SPEC-worker-v2.0.md`). `apps/worker` **CHƯA tồn tại trong code** tại
thời điểm viết app này (2026-08-22) — mọi hàm ở đây đã tách khỏi CLI framing
(`runIngestionOnce` ở `ingestion-run.ts`), nên khi
`apps/worker` được dựng, chỉ cần gọi lại đúng các hàm này từ 1 cron handler,
KHÔNG cần viết lại logic. Cho tới lúc đó, chạy tay hoặc qua 1 scheduled job
đơn giản: hiện là app Coolify `hnca-ingestion` chạy `run-loop.ts` (mục "Chạy lặp trên Coolify" ở trên).

## Review độc lập (`panda-review`, Claude Opus qua Fleet, 2026-08-22)

Vòng 1 FAIL — 4 vấn đề, đã fix trong cùng lượt:
1. So sánh `content_hash` dùng `Set` thay vì multiset — `[A,B,B]` vs `[A,A,B]`
   bị coi là "unchanged" sai. Fix: `hashMultisetEqual()` (`content-hash.ts`,
   sort rồi so từng phần tử), dùng lại ở cả `ingest-resource.ts` và
   `ingest-video.ts`, kèm 4 test case mới trong `content-hash.spec.ts`.
2. `ingest-video.ts`: khi transcript về rỗng SAU KHI trước đó đã có chunk,
   code xoá chunk cũ nhưng trả `status: "unchanged"` (sai — dữ liệu đã đổi).
   Fix: kiểm tra `hadExisting` trước khi xoá, trả `"reingested"` nếu có xoá
   thật, chỉ `"unchanged"` khi trước đó cũng rỗng.
3. `pdf-extractor.ts` import `pdf-parse` (root) có debug harness top-level
   đọc file test không tồn tại trong gói publish — rủi ro crash ngay lúc
   import trong môi trường ESM. Fix: import thẳng
   `pdf-parse/lib/pdf-parse.js` (bỏ qua harness).
4. `pnpm-lock.yaml` chưa có `apps/ingestion`/`pdf-parse` — KHÔNG tự fix được
   (sandbox không có `pnpm`). Xem mục **"Việc Panda BẮT BUỘC làm trước khi
   commit/CI"** ngay dưới.

Bảo mật (điều kiện cứng, review riêng): **PASS** — quét không tìm thấy giá
trị API key thật nào trong repo, chỉ tên biến `WHISPER_API_KEY`.

## Việc Panda BẮT BUỘC làm trước khi commit/CI

1. **Deploy Qdrant qua Coolify** (project `hnca`, network `coolify` nội
   bộ) — 🟠 đã tạo resource, container đang `Exited` (đang debug qua Runtime
   Logs). Set `QDRANT_URL` (+ `QDRANT_API_KEY` nếu bật auth) ở cả `hnca-api`
   và `apps/ingestion`.
2. ~~`pnpm install` ở root repo~~ — ✅ xong (Panda chạy trên Mac 2026-08-22),
   `pnpm-lock.yaml` đã cập nhật (gỡ `@lancedb/lancedb`/`apache-arrow`, thêm
   `@qdrant/js-client-rest@1.19.0`).
3. ~~`pnpm --filter @hnca/ingestion typecheck`~~ — ✅ PASS.
4. ~~`pnpm --filter @hnca/ingestion test`~~ — ✅ 32/32 PASS (18 test cũ +
   14 test mới cho `qdrant-writer.ts`, thêm sau review độc lập vòng 1 bắt
   thiếu coverage).
5. **Review độc lập cho `qdrant-writer.ts`/`qdrant-vector-store.adapter.ts`**
   — ✅ vòng 1 (`panda-review`, Claude Opus) chạy 2026-08-22, verdict FAIL
   (thiếu test `qdrant-writer.ts`, doc mâu thuẫn, vài nit) — đã sửa hết, chờ
   vòng 2 xác nhận PASS trước khi coi xong.
6. Chạy `pnpm run` thật với ≥1 lesson thật (Postgres/R2/Gemini/Whisper/
   Qdrant đều chưa verify live) trước khi ingest hàng loạt — chờ Qdrant chạy
   được đã (mục 1).
7. **Rotate Whisper API key** đã dán trực tiếp trong chat lúc quyết định
   dùng Whisper — không lưu trong repo nhưng vẫn nên coi là đã lộ.

## Giới hạn đã biết (chưa xử lý, KHÔNG âm thầm bỏ qua)

- **PDF text-as-image** (slide scan/screenshot, không có text layer thật):
  `getTextContent()` trả rỗng → resource bị báo `status: "empty"` trong log,
  KHÔNG throw. Cần OCR để xử lý — ngoài phạm vi bản này.
- **`video_provider = 'cloudflare_stream'`**: chưa hỗ trợ (SPEC-rag §4:
  "cần kiểm tra thật, chưa xác nhận"). `VideoTranscriber.transcribe` throw
  rõ ràng, `ingest-video.ts` bắt lỗi này và báo `status: "skipped"` (không
  crash batch), log `skipReason`.
- **`release_policy_snapshot`**: luôn ghi placeholder tĩnh (xem docstring
  `ingest-resource.ts`) — field này CHỈ debug, KHÔNG dùng để authorize
  (authorization luôn tính real-time từ Postgres tại query time, §5 SPEC-rag).
- **Qdrant scroll**: orphan cleanup phân trang theo `next_page_offset` tới
  hết; đọc chunk của MỘT nguồn (`scrollExisting`) dùng `limit: 10_000` một
  lần.
- **`qdrant-writer.ts`/`qdrant-vector-store.adapter.ts` CHƯA smoke-test
  thật với Qdrant server thật** (viết trong sandbox không có Qdrant chạy) —
  đối chiếu API qua tài liệu chính thức `@qdrant/js-client-rest@1.19.0`
  (`client.query`/`.upsert`/`.scroll`/`.delete`/`.createCollection`), chưa
  chạy end-to-end. **PANDA CẦN DRY-RUN THẬT** sau khi Qdrant deploy xong.
