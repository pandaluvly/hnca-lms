# Kết nối trợ lý AI của bạn với Hưng nghiệp cùng AI

Bạn có thể dùng trợ lý AI của riêng mình (Claude, ChatGPT…) để xem lịch học, bài tập, điểm và nộp bài
của bạn tại Hưng nghiệp cùng AI. Trợ lý chỉ thấy dữ liệu của chính tài khoản bạn đăng nhập.

- **Địa chỉ kết nối (MCP server URL):** `https://app.hungnghiepcungai.com/mcp`
- **Đăng nhập:** bằng tài khoản Google bạn đang dùng để học ở `app.hungnghiepcungai.com`.

## Cách nhanh: dán prompt cho trợ lý tự cài

Nếu bạn dùng trợ lý chạy trên máy (Claude Code, Codex, Hermes / AI for Boss, Cursor…), copy nguyên một khối dưới
đây dán vào trợ lý. Trợ lý tự thêm kết nối; bạn chỉ cần đăng nhập Google và bấm **Đồng ý** khi trình duyệt mở.

**Prompt chung (mọi trợ lý):**

```text
Hãy thêm MCP server cho tôi:
- Tên: hnca
- Loại: HTTP (Streamable HTTP), URL: https://app.hungnghiepcungai.com/mcp
- Đăng nhập: OAuth 2.1 (server hỗ trợ đăng ký client tự động DCR + PKCE). Metadata:
  https://app.hungnghiepcungai.com/.well-known/oauth-protected-resource/mcp
Yêu cầu:
1. Dùng đúng cách cấu hình MCP của chính bạn (đọc tài liệu/cấu hình của bạn, đừng đoán).
2. Không nhập token tay, không thêm header Authorization — để OAuth tự lo.
3. Không sửa hay xoá các MCP server khác đang có.
4. Mở trình duyệt để tôi đăng nhập Google và bấm "Đồng ý".
5. Xong thì gọi thử một công cụ của hnca (ví dụ xem lịch học hoặc danh sách bài tập của tôi) và cho tôi xem kết quả.
Nếu bạn không hỗ trợ MCP qua HTTP có OAuth, hãy dừng và nói rõ, đừng tìm cách vòng.
```

**Claude Code:**

```text
Chạy: claude mcp add --transport http hnca https://app.hungnghiepcungai.com/mcp
Sau đó hướng dẫn tôi gõ /mcp, chọn hnca → Authenticate để đăng nhập Google và bấm "Đồng ý",
rồi gọi thử một công cụ của hnca và cho tôi xem kết quả. Không đụng MCP server khác.
```

**Codex CLI:**

```text
Chạy: codex mcp add hnca --url https://app.hungnghiepcungai.com/mcp
Rồi đăng nhập (trình duyệt sẽ mở — tôi sẽ bấm "Đồng ý"), sau đó gọi thử một công cụ của hnca
và cho tôi xem kết quả. Không đụng MCP server khác.
```

Claude trên web/app và ChatGPT không cài bằng prompt được — làm theo các bước bấm bên dưới.

## Claude (claude.ai hoặc Claude Desktop)

1. Mở **Customize → Connectors**, bấm **Add** → **Add custom connector**.
2. **Name:** `Hưng nghiệp cùng AI`. **MCP server URL:** `https://app.hungnghiepcungai.com/mcp`. Bấm **Continue**.
3. Ở bước 2, Claude tự nhận ra cách đăng nhập (hai ô có nhãn **Detected**): giữ **Sign in now** và
   **Register automatically**, bấm **Add**.
4. Trình duyệt mở trang đăng nhập Hưng nghiệp cùng AI → **Đăng nhập bằng Google**.
5. Trang **Cho phép kết nối** ghi "**Claude** muốn truy cập…" và "chuyển tới **claude.ai**". Đúng như vậy thì bấm **Đồng ý**.
   Nếu dùng Claude Desktop, trình duyệt hỏi tiếp "Finish connecting a connector?" → bấm **Continue connecting**.
6. Connector hiện trong danh sách cùng các công cụ. Mặc định mỗi công cụ **Needs approval** — Claude hỏi bạn trước mỗi lần dùng.

## Codex CLI

```bash
codex mcp add hnca --url https://app.hungnghiepcungai.com/mcp
```

Lần đầu dùng, Codex mở trình duyệt để đăng nhập và bấm **Đồng ý**. Nếu trang đồng ý hiện hai lần liền nhau, cứ bấm **Đồng ý** cả hai.

## Google Antigravity (app trên máy)

1. Mở **Settings → Customizations → Installed MCP Servers**, bấm **Add MCP** (hoặc **Open MCP Config**) và thêm server
   `hnca` với URL `https://app.hungnghiepcungai.com/mcp`.
2. Dòng `hnca` báo đỏ "Unauthorized" là bình thường — bấm **Authenticate**.
3. Trình duyệt mở: đăng nhập Google, trang **Cho phép kết nối** ghi "**Google Antigravity**… chuyển tới
   **antigravity.google**" → bấm **Đồng ý**.
4. Trang Antigravity hiện một mã: bấm **Copy to Clipboard**, quay lại app, dán vào ô dưới `hnca` rồi bấm **Submit**.
5. `hnca` chuyển chấm xanh, hiện số công cụ là xong.

## ChatGPT

Trong ChatGPT, vào **Settings → Connectors** (cần gói có hỗ trợ connector tuỳ chỉnh), thêm connector mới với cùng
địa chỉ ở trên, rồi đăng nhập Google và bấm **Đồng ý** như bước 4–5. Các bước này chưa được thử trên ChatGPT.

## Bạn có thể hỏi gì

| Bạn hỏi | Trợ lý làm |
| --- | --- |
| "Tuần này mình học gì?" | Xem lịch các buổi sắp tới của lớp bạn |
| "Mình còn bài tập nào chưa nộp?" | Liệt kê bài tập đang mở và hạn nộp |
| "Bài buổi 3 mình được mấy điểm, nhận xét gì?" | Xem điểm và nhận xét đã chấm |
| "Cho mình tài liệu buổi 2" | Lấy tài liệu của buổi đã mở |
| “Mua tên miền ở đâu, iNET hay MegaHost?” | Tìm trong kho kiến thức (`search_knowledge`): bài học, tài liệu của khoá và lớp, kiến thức chung. Trả các đoạn liên quan kèm nguồn |
| “Đọc cho mình cả tài liệu Sổ tay G0” | Đọc trọn một tài liệu trong kho (`read_knowledge_document`) |
| "Lưu nháp bài này giúp mình" | Lưu bản nháp, chưa nộp |
| "Nộp bài này" | Cho bạn xem lại nội dung, **chỉ nộp khi bạn xác nhận** |
| "Tìm bài về viết đề bài cho AI" | Tìm trong mục Tài liệu rồi đọc bài khớp nhất cho bạn |

**Kho kiến thức:** trợ lý tìm và đọc đúng những tài liệu mà Bé Thông trên web cho bạn xem, không rộng hơn. Lớp đã tắt
hỏi Bé Thông hoặc bạn đã hết khoá thì cả hai công cụ đều bị chặn. Tài liệu PDF chỉ tìm được đoạn liên quan; đọc trọn
chỉ áp dụng cho tài liệu markdown và văn bản thuần, quá 200.000 ký tự thì bị cắt. Giảng viên và quản trị cũng dùng
được hai công cụ này, trong phạm vi lớp mình phụ trách (quản trị: mọi lớp).

**Nộp file:** trợ lý không gửi được file trực tiếp. Khi bạn cần nộp file, trợ lý đưa một link
`/nop-file?…` dùng một lần, có hạn ngắn. Mở link bằng trình duyệt đang đăng nhập **đúng tài khoản của bạn**,
thả file vào, rồi quay lại bảo trợ lý "nộp bài với file vừa tải lên".

Buổi học chưa mở thì trợ lý cũng không xem trước hay nộp bài được — giống trên web.

**Mục Tài liệu:** trợ lý tìm và đọc các bài đã đăng trong mục Tài liệu, giống bạn đọc trên web. Chỉ người đã
ghi danh học (đang học hoặc đã hoàn thành) và đội ngũ giảng dạy dùng được; người chưa học sẽ nhận thông báo
chưa có quyền. Bài đang chờ duyệt, bị từ chối hay đã gỡ thì trợ lý không thấy.

## Ngắt kết nối

Xoá connector trong cài đặt của trợ lý. Nếu nghi ngờ có người khác dùng, báo ban tổ chức để thu hồi quyền truy cập.

---

## Dành cho quản trị viên

Tài khoản quản trị (academic admin / super admin) kết nối cùng cách trên và có thêm công cụ: xem chương trình, khoá,
giáo trình; tạo khoá, version, bài học, bài tập, lớp, buổi; xuất bản version; phân công giảng viên; mở ghi danh;
cấp version mới cho lớp cũ; thống kê ghi danh và danh sách học viên (chỉ tên + trạng thái).

- Mỗi công cụ có đúng quyền của màn hình web tương ứng — không rộng hơn.
- Mọi thao tác ghi qua trợ lý được lưu nhật ký với kênh `mcp` (tách thống kê với thao tác trên web).
- Trợ lý có thể đề xuất sai; với thao tác như **xuất bản version** hay **mở ghi danh**, đọc kỹ trước khi đồng ý.
