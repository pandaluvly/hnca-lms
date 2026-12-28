# hnca

Hệ thống học tập cho một trung tâm đào tạo nhỏ: lớp học, lịch học, bài học, bài tập, điểm danh, chứng nhận và một trợ lý AI trả lời học viên. Giao diện tiếng Việt.

Hưng Nghiệp Cùng AI đang dùng hệ thống này để vận hành lớp thật. Mã nguồn được mở để học viên chép về và tự dựng bản của mình.

English: [README.md](README.md)

## Có gì và chưa có gì

Phần lõi chỉ cần ba thứ: web, API và Postgres. Zoom, Zalo, kho lưu file và trợ lý AI là phần gắn thêm, xem mục [Dịch vụ tuỳ chọn](#dịch-vụ-tuỳ-chọn).

Vài giới hạn nên biết trước khi bắt tay vào làm:

- Chỉ đăng nhập được bằng Google, nên chạy thử trên máy mình cũng phải tạo OAuth client của Google.
- Không có trang tự đăng ký. Quản trị ghi danh học viên bằng email trước, rồi học viên đăng nhập bằng đúng tài khoản Google ấy.
- Chưa có màn hình thêm giảng viên hay quản trị khác. Dùng lại câu SQL ở bước 5, đổi vai trò thành `trainer`, `mentor` hoặc `academic_admin`.
- Tên trung tâm, logo, thông tin liên hệ và chính sách quyền riêng tư đang viết thẳng trong mã nguồn. Xem mục [Đổi thành của bạn](#đổi-thành-của-bạn).
- Chưa có lệnh cài một phát là xong. Nội dung khoá học, dữ liệu học viên và chữ ký không nằm trong repo này.

## Các phần ghép với nhau thế nào

```
trình duyệt ──► reverse proxy ──┬──► apps/web   (Next.js, cổng 3100)
                một địa chỉ     └──► apps/api   (NestJS, cổng 3001) ──► Postgres
                                                                          ▲
                                     apps/worker (việc chạy nền) ─────────┘
```

Reverse proxy là người gác cổng: nhận mọi yêu cầu ở một địa chỉ rồi chuyển cho web hoặc API. Hai phần này bắt buộc dùng chung một địa chỉ, vì cookie phiên đăng nhập mang tiền tố `__Host-`. Để ở hai tên miền thì không đăng nhập được.

| Thư mục | Làm gì | Phần lõi có cần không? |
|---|---|---|
| `apps/web` | Trang cho học viên, giảng viên, quản trị | Có |
| `apps/api` | Toàn bộ luật nghiệp vụ, đăng nhập, REST API, máy chủ MCP | Có |
| `apps/worker` | Thông báo, email, mở buổi học theo lịch, các việc của Zoom | Nên có |
| `apps/zalo-bot` | Bot Zalo, nhắc lịch học | Không |
| `apps/bot` | Bot Telegram | Không |
| `apps/ingestion` | Nạp bài học và tài liệu vào Qdrant cho trợ lý | Không |
| `apps/stt` | Chuyển bản ghi buổi học thành phụ đề (Python) | Không |
| `packages/*` | Mã dùng chung giữa các app | Có |
| `db/migrations` | Cấu trúc database, viết bằng SQL | Có |

## Chuẩn bị

- Git.
- Node.js 22 và Corepack (công cụ tự cài đúng phiên bản pnpm).
- Docker, ở đây dùng để chạy Postgres 16 và reverse proxy Caddy.
- Một tài khoản Google để tạo OAuth client.

## Chạy phần lõi trên máy bạn

Các lệnh dưới đây dành cho macOS hoặc Linux. Clone repo này về, `cd` vào thư mục đó rồi chạy mọi lệnh từ đấy.

**1. Cài thư viện và build các gói dùng chung.**

```bash
corepack enable
pnpm install
pnpm --filter "./packages/*" build
```

**2. Bật Postgres và tạo bảng.**

```bash
docker run -d --name hnca-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=hnca \
  -p 127.0.0.1:5432:5432 postgres:16-alpine
cp .env.example .env
unset DATABASE_URL
until docker exec hnca-pg pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
pnpm migrate
```

Dòng `until` chờ tới khi Postgres sẵn sàng. Cuối cùng thấy dòng `Xong toàn bộ migration.` là được.

Đừng bỏ dòng `unset`. Nếu cửa sổ lệnh đã có sẵn biến `DATABASE_URL` thì biến đó thắng file `.env`, và bạn sẽ tạo bảng nhầm vào database khác.

**3. Tạo OAuth client của Google.** Vào [Google Cloud console](https://console.cloud.google.com/auth/clients), tạo client loại *Web application* và thêm redirect URI sau:

```
http://localhost:8080/api/auth/callback/google
```

Khi ứng dụng còn ở chế độ thử nghiệm, nhớ thêm email của bạn vào danh sách người dùng thử. Hướng dẫn của Google: [OAuth 2.0 cho ứng dụng web](https://developers.google.com/identity/protocols/oauth2/web-server).

**4. Tạo file cấu hình và các khoá bí mật.**

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
for key in BETTER_AUTH_SECRET BOT_SERVICE_SECRET ZALO_BOT_SERVICE_SECRET ZALO_UNLINK_TOKEN_SECRET; do
  sed -i.bak "s/^$key=.*/$key=$(openssl rand -hex 32)/" apps/api/.env
done
rm apps/api/.env.bak
```

Sau đó mở `apps/api/.env`, điền `GOOGLE_CLIENT_ID` và `GOOGLE_CLIENT_SECRET`. Các dòng khác cứ để nguyên.

**5. Thêm chính bạn làm quản trị đầu tiên.** Thay email bằng tài khoản Google bạn sẽ dùng để đăng nhập.

```bash
docker exec -i hnca-pg psql -U postgres -d hnca -v ON_ERROR_STOP=1 \
  -v email='ban@gmail.com' -v name='Tên của bạn' <<'SQL'
WITH new_user AS (
  INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES (:'email', :'name') RETURNING id
)
INSERT INTO he_thong.user_roles (user_id, role) SELECT id, 'super_admin' FROM new_user;
SQL
```

Thấy `INSERT 0 1` là được.

**6. Bật API, web và proxy.** Hai lệnh đầu chạy liên tục, nên mỗi lệnh cần một cửa sổ riêng. Lệnh thứ ba chạy ở một cửa sổ khác.

```bash
unset DATABASE_URL
pnpm --filter @hnca/api build && pnpm --filter @hnca/api start
```

```bash
pnpm --filter @hnca/web dev
```

```bash
docker run -d --name hnca-proxy -p 127.0.0.1:8080:8080 \
  --add-host=host.docker.internal:host-gateway \
  -v "$PWD/deploy/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine
```

**7. Kiểm tra.** Lệnh `curl localhost:8080/health/ready` phải trả về `{"status":"ok","db":true}`. Sau đó mở <http://localhost:8080> bằng Chrome hoặc Firefox rồi đăng nhập. Luôn vào cổng 8080, đừng vào 3100: đăng nhập chỉ chạy khi đi qua proxy.

**8. Bật worker** (nên có), ở một cửa sổ mới. Thiếu worker thì buổi học không tự mở theo lịch, thông báo và email cũng không được gửi.

```bash
cp apps/worker/.env.example apps/worker/.env
unset DATABASE_URL
pnpm --filter @hnca/worker dev
```

Không có Redis thì worker vẫn khởi động, nhưng sẽ báo lỗi kết nối liên tục cho tới khi `REDIS_URL` trỏ tới một Redis thật. Chạy `docker run -d --name hnca-redis -p 127.0.0.1:6379:6379 redis:7-alpine` là đủ.

## Cấu hình

Trừ `apps/stt`, mỗi app có một file `.env.example` liệt kê các biến và ghi rõ biến nào bắt buộc. API và worker tự kiểm lúc khởi động; biến nào thiếu hoặc sai thì dừng lại và báo tên biến đó.

Phần lõi cần các biến sau trong `apps/api/.env`:

| Biến | Ví dụ | Ghi chú |
|---|---|---|
| `DATABASE_URL` | `postgresql://user:pass@localhost:5432/hnca` | |
| `BETTER_AUTH_SECRET` | 64 ký tự hex ngẫu nhiên | Khoá ký phiên đăng nhập, tối thiểu 32 ký tự |
| `BETTER_AUTH_URL` | `https://hoc.example.com` | Địa chỉ mọi người mở. Phải khớp redirect URI khai ở Google |
| `HNCA_WEB_BASE_URL` | `https://hoc.example.com` | Dùng để dựng link, thường giống dòng trên |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | lấy từ Google | |
| `BOT_SERVICE_SECRET`, `ZALO_BOT_SERVICE_SECRET`, `ZALO_UNLINK_TOKEN_SECRET` | ngẫu nhiên, mỗi khoá một giá trị | Không chạy bot vẫn phải đặt, vì các đường dẫn API mà chúng bảo vệ lúc nào cũng có |

## Dịch vụ tuỳ chọn

API không khởi động nếu thiếu các biến của R2, Gemini hoặc Qdrant, kể cả khi bạn không dùng tới. Giá trị giả trong `.env.example` đủ để qua bước kiểm này; tính năng liên quan sẽ báo lỗi khi có người dùng tới. Khoá Zoom và khoá model thì để trống được.

| Dịch vụ | Biến | Thiếu thì |
|---|---|---|
| Cloudflare R2 (lưu file) | `R2_*` ở api, worker | Không tải file lên hay xuống được: bài nộp dạng file, ảnh bài viết, tài liệu, bản ghi. Không cấp được chứng nhận |
| Claude hoặc Gemini (trợ lý) | `ANTHROPIC_API_KEY`, hoặc đủ ba biến `ASSISTANT_GEMINI_*` | Hỏi trợ lý thì báo lỗi (502). Phần AI đọc giúp bài nộp cũng không chạy |
| Gemini + Qdrant (tra cứu) | `GEMINI_API_KEY`, `QDRANT_URL`; chạy thêm `apps/ingestion` (app này đòi khoá R2 thật và `WHISPER_API_KEY`) | Trợ lý không tra được bài học và tài liệu |
| Zoom | `ZOOM_*` ở api, worker | Không tự tạo phòng, không vào lớp ngay trên web, không có điểm danh và bản ghi từ Zoom |
| Zalo | chạy `apps/zalo-bot` | Không trò chuyện, nhắc lịch hay báo cho đội ngũ qua Zalo |
| Telegram | `TELEGRAM_*` ở worker; chạy `apps/bot` | Không trò chuyện hay quản lý nhóm qua Telegram |
| Brevo (email) | `BREVO_API_KEY`, `MAIL_FROM`, `HNCA_WEB_BASE_URL`, `ZALO_BOT_CHAT_URL` ở worker | Không gửi email. Mỗi thư được ghi lại với trạng thái `config_missing`. Email chào học viên luôn có nút Zalo: đặt link bot của bạn, hoặc sửa mẫu email nếu không có bot |
| n8n | `N8N_*` ở worker | Sự kiện không được chuyển sang quy trình tự động của bạn |
| Chuyển tiếng thành chữ | `STT_SERVICE_TOKEN` ở api; chạy `apps/stt` | Không có phụ đề tạo từ bản ghi |
| Đơn từ website | `WEBSITE_WEBHOOK_SECRET` ở api | Không nhận đơn đã thanh toán từ website khác (503) |

Trình duyệt tải file thẳng lên R2, nên bucket cần luật CORS cho phép `PUT` và `GET` từ địa chỉ web của bạn, kèm header `Content-Type`. Chứng nhận dùng nền mẫu cho tới khi bạn đưa ảnh của mình lên: xem [`apps/api/assets/chung-nhan/README.md`](apps/api/assets/chung-nhan/README.md). Phần chuyển tiếng thành chữ có hướng dẫn riêng ở [`apps/stt/README.md`](apps/stt/README.md).

## Trước khi có học viên thật

Các bước ở trên kết nối bằng tài khoản có toàn quyền của Postgres. Chạy thử trên máy thì được, có dữ liệu thật thì không. Trên máy chủ, hãy làm bốn việc sau.

1. **Dùng các tài khoản database ít quyền.** Với một database trống, script dưới đây tạo tài khoản, dựng bảng và cấp cho mỗi tài khoản một bộ quyền giới hạn thay vì toàn quyền. Script này thay cho bước 2, và cần có `psql`, Node.js cùng tài khoản `postgres` toàn quyền.

   ```bash
   export DB='postgresql://postgres:MAT_KHAU@MAY_CHU:5432/hnca'
   # Chỉ khi bạn sẽ chạy apps/ingestion: tạo tài khoản của nó trước.
   psql "$DB" -c "CREATE ROLE hnca_ingestion_user LOGIN PASSWORD 'DOI_MAT_KHAU'"
   PRODLIKE_ROLE_PASSWORD='DOI_MAT_KHAU_KHAC' bash db/prodlike/setup.sh "$DB"
   psql "$DB" -c 'COMMENT ON DATABASE hnca IS NULL'
   ```

   **Đừng bỏ dòng cuối.** Script này vốn viết cho database thử: nó đánh dấu database, và lần chạy sau sẽ xoá rồi dựng lại database nào còn dấu đó. Gỡ dấu rồi thì script từ chối đụng vào dữ liệu của bạn.

   Sau đó dùng `hnca_api_user` cho `apps/api`, `hnca_worker_user` cho `apps/worker` và `hnca_zalobot_user` cho `apps/zalo-bot`. Ban đầu cả ba dùng chung mật khẩu bạn vừa truyền vào; hãy đổi mỗi tài khoản một mật khẩu bằng `ALTER ROLE`.

2. **Chạy HTTPS trên một tên miền.** Bắt đầu từ [`deploy/Caddyfile`](deploy/Caddyfile). Đặt `BETTER_AUTH_URL` và `HNCA_WEB_BASE_URL` thành tên miền đó, rồi thêm redirect URI mới ở Google. Đừng mở các cổng 3001, 3002, 3100 và cổng Postgres ra internet.
3. **Kiểm header `CF-Connecting-IP`.** API tin header này khi giới hạn số lần đăng nhập. Proxy của bạn phải tự ghi đè nó như Caddyfile mẫu đang làm, trừ khi mọi truy cập đều đi qua Cloudflare.
4. **Sao lưu Postgres**, và thử khôi phục một lần trước khi cần tới.

Mỗi app có Dockerfile riêng. Build từ thư mục gốc của repo, ví dụ `docker build -f apps/api/Dockerfile .`; riêng `apps/stt` build từ chính thư mục của nó.

**Khi cập nhật về sau:** `pnpm migrate` chỉ chạy được trên database trống. Lấy mã mới về thì chạy riêng các file mới trong `db/migrations`, đúng thứ tự, bằng `psql "$DB" -v ON_ERROR_STOP=1 -f <file>`. Đọc [`db/migrations/README.md`](db/migrations/README.md) trước, vì chạy lại vài file cũ sẽ kéo theo phải chạy lại file khác.

## Đổi thành của bạn

Đổi những chỗ sau trước khi cho ai xem trang, nếu không học viên của bạn sẽ thấy tên và email của chúng tôi:

| Đổi gì | Ở đâu |
|---|---|
| Số điện thoại liên hệ | `NEXT_PUBLIC_SUPPORT_PHONE` cho web (đọc lúc build), `SUPPORT_PHONE` cho worker và các bot. Để trống thì không hiện số nào |
| Email liên hệ | `apps/web/lib/lien-he.ts`, `apps/worker/src/modules/mail/notification-template.ts` |
| Logo và biểu tượng | `apps/web/public/` |
| Tiêu đề trang và tên ứng dụng | `apps/web/app/layout.tsx`, `apps/web/app/manifest.ts` |
| Chính sách quyền riêng tư | `apps/web/app/chinh-sach-quyen-rieng-tu/`. Nội dung ở đó mô tả cách trung tâm chúng tôi dùng dữ liệu, nên bạn phải tự viết bản của mình |
| Nội dung email | `apps/worker/src/modules/mail/notification-template.ts` |
| Chữ trên chứng nhận | `apps/api/src/modules/chung-nhan/chung-nhan.pdf.ts` |
| Khảo sát cuối khoá | Do các migration `055`, `070` và `071` tạo ra |

Xong thì tìm `Hưng Nghiệp Cùng AI` và `hungnghiepcungai` trong toàn bộ mã nguồn để đổi nốt chỗ còn lại.

## Lỗi hay gặp

| Bạn thấy | Vì sao và cách xử lý |
|---|---|
| `Invalid environment configuration` | Các dòng ngay dưới nêu tên từng biến cần sửa trong `apps/api/.env` |
| `relation "nguoi_dung" already exists` | `pnpm migrate` chạy trên database đã có bảng. Nếu là máy thử, xoá container (`docker rm -f hnca-pg`) rồi làm lại bước 2. Dữ liệu trong đó sẽ mất |
| Google báo `redirect_uri_mismatch` | Redirect URI ở Google phải giống hệt `BETTER_AUTH_URL` + `/api/auth/callback/google`, từng ký tự một |
| Đăng nhập Google xong nhưng trang báo email chưa được ghi danh | Chưa có người dùng nào mang email đó. Kiểm lại bước 5; với học viên thì quản trị phải thêm vào lớp trước |
| `port is already allocated` hoặc `address already in use` | Có chương trình khác đang dùng cổng 5432, 8080, 3001 hoặc 3100. Tắt nó đi rồi chạy lại |
| Bấm đăng nhập là lỗi ngay | Bạn đang mở cổng 3100. Hãy vào cổng 8080 |
| Vừa đăng nhập xong lại bị thoát ra | Trình duyệt từ chối cookie bảo mật khi địa chỉ là `http`. Safari có thể như vậy; trên máy thử hãy dùng Chrome hoặc Firefox |
| Proxy trả lỗi 502 | API hoặc web chưa chạy |

## Phát triển tiếp

`bash scripts/verify.sh` chạy bộ kiểm mà chúng tôi dùng trước mỗi lần đẩy mã. Test có database cần một Postgres dùng xong bỏ; đừng bao giờ trỏ vào dữ liệu thật. Đặc tả nằm ở [`docs/spec`](docs/spec), còn [`docs/huong-dan-ket-noi-mcp.md`](docs/huong-dan-ket-noi-mcp.md) chỉ cách nối trợ lý AI của bạn vào hệ thống qua MCP.

Nếu tìm thấy lỗ hổng bảo mật, hãy làm theo [SECURITY.md](SECURITY.md), đừng mở issue.

## Giấy phép

Apache-2.0, © 2026 Panda (Pandify). Xem [LICENSE](LICENSE). Khi chia sẻ lại bản của bạn, hãy giữ file [NOTICE](NOTICE).

Giấy phép này không trao quyền dùng tên và logo Hưng Nghiệp Cùng AI làm nhãn hiệu. Các phông chữ trong `apps/api/assets/fonts` dùng SIL Open Font License, file giấy phép nằm ngay cạnh. Zoom Meeting SDK được cài từ npm và theo điều khoản riêng của Zoom.
