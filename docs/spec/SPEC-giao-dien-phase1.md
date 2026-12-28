# SPEC — Giao diện Phase 1 (từ mẫu Figma Panda duyệt 24/10)

> **Nguồn:** Figma "HNCA — Design System" `osA7JWL0T6K39uvO2pBPRo`, trang **Nền tảng** (`63:2`) và **Đề xuất**
> (`68:2`). Panda duyệt 24/10: "còn lại khá ổn". Ảnh từng màn chép vào `.ai/figma-phase1/*.png` (tên file có node id)
> để thợ xem không cần Figma.
>
> **File này là nơi DUY NHẤT** của luật bố cục, component chung và hình từng màn Phase 1. Màu, cỡ chữ, bán kính:
> `DESIGN-TOKENS.md`. Hành vi, dữ liệu, trạng thái: `SPEC-web-ui.md` (học viên) và `SPEC-web-ui-staff.md` (staff);
> các mục bố cục trong hai file đó trỏ sang đây.
>
> **Không đổi API, DTO, schema, quyền.** Mọi màn chỉ sắp lại và đổi kiểu thứ đã có. Chỗ nào mẫu cần dữ liệu hay
> màn chưa tồn tại ⇒ ghi ở §9, KHÔNG tự làm.

## 1. Luật bố cục — mọi chữ nằm trong thẻ (Panda 24/10)

- Nền trang (`--bg`) chỉ là khoảng giữa các thẻ. **Không đặt chữ trực tiếp lên nền**, kể cả lời chào, tiêu đề trang,
  dòng "Đã học 0/3 buổi", ghi chú cuối trang, câu "giờ Việt Nam".
- Đầu trang (lời chào, quay lại, eyebrow, tiêu đề, phụ đề, chip trạng thái, hàng tab) gom vào **một** thẻ: **Thẻ đầu
  trang** (§3.2).
- Ghi chú cuối trang đặt vào thẻ liên quan (vd "Tất cả giờ theo giờ Việt Nam." ở chân thẻ lịch).
- Áp cho mọi màn trong shell (học viên, giảng viên, quản trị, thông báo, hồ sơ, khoá học) và trang đăng nhập / lỗi
  đăng nhập (một thẻ trắng giữa màn). Màn chưa có mẫu cũng theo luật này.
- Khoảng cách giữa các thẻ: 20px (`gap-5`), lề trang 16px mobile.
- Ngoại lệ: thanh trên, tab dưới, sidebar (khung shell); màn QR check-in toàn màn hình; sheet Bé Thông mobile.

## 2. Chữ, ngày giờ, chính tả

### 2.1. Tám bậc chữ
Bảng ở `DESIGN-TOKENS.md §3` (Tiêu đề trang 20 · Số chính 28 · Tiêu đề thẻ 16 · Nội dung 14 · Nội dung nhỏ 13 · Nhãn
nút 15 · Metadata 12 · Eyebrow 10.5). Component chung (§3) mang sẵn bậc chữ; màn không tự đặt cỡ chữ cho tiêu đề
trang, tiêu đề thẻ, eyebrow.

### 2.2. Một mẫu ngày giờ
- Buổi học: `T7, 24/10 · 19:30 – 22:30` (thứ viết tắt T2…T7, CN; dd/MM; giờ 24h; gạch nối "–" có khoảng trắng).
- Thêm năm (`T7, 24/10/2027`) chỉ khi khác năm hiện tại theo múi giờ lớp.
- Không lặp "Giờ Việt Nam (GMT+7)" sau từng dòng. Mỗi màn có giờ ghi **một lần** câu múi giờ, ở chân thẻ chứa danh
  sách giờ: "Tất cả giờ theo {timezoneLabel(tz)}." — lấy từ `timezoneLabel`, không viết cứng "Việt Nam" (giữ
  `SPEC-web-ui §5.1`: hiển thị theo `cohort.timezone`).
- Thẻ buổi tiếp theo: giờ dùng bậc **Số chính** (`tabular-nums`), ngày đứng dòng dưới (`T6, 30/10`).
- Một hàm dựng chuỗi (`lib/format.ts`), mọi màn gọi nó; không ghép chuỗi ngày giờ tại chỗ.

### 2.3. Lời chào và chính tả
- Lời chào: `Chào {cachGoiTuMe(me)}` ở mọi khu (bỏ "Xin chào, …").
- Chính tả **"khoá"** (không "khóa") trong chữ hiện lên màn hình.

## 3. Component chung

Đặt ở `apps/web/components/ui/`. Màn **không** tự dựng lại các khối dưới đây bằng class rời.

### 3.1. Card — `Kiểu=Thường | Nổi bật`
- Nền `--surface`, viền 1px `--border-hn`, bo `--radius-lg` (18), đệm 20, khoảng cách trong 12.
- Đầu thẻ (tuỳ chọn): eyebrow (bậc Eyebrow, màu `--text-tertiary`) trên tiêu đề `<h2>` (bậc Tiêu đề thẻ, `--text`).
  **Bỏ dải màu chữ HOA** ở đầu thẻ (`SectionCard`, `Eyebrow` của JIT) — một kiểu tiêu đề cho cả ba vai.
- **Nổi bật**: viền 1.5px `--primary`, eyebrow màu `--primary`. Chỉ dùng cho **việc tiếp theo** (thẻ JIT học viên, buổi
  dạy tiếp theo của giảng viên, thẻ "Vào lớp" ở trang buổi). Mỗi màn tối đa một thẻ Nổi bật.
- Không bóng đổ đậm; nếu giữ bóng thì `--shadow-soft`. Viền chỉ trang trí (DESIGN-TOKENS §2.3).
- Thẻ bấm được cả thẻ (danh sách lớp) có chevron phải, cả thẻ là một `<a>`, vùng chạm ≥ 44px.

### 3.2. Thẻ đầu trang (PageHeader)
Một thẻ Card Thường chứa theo thứ tự, mục nào không có thì bỏ:
1. Lời chào (bậc Nội dung nhỏ, `--text-secondary`) — chỉ ở trang chủ của khu.
2. Link quay lại `← {tên trang cha}` (bậc Nhãn nút, `--primary`, vùng chạm 44).
3. Eyebrow (tên lớp / mã lớp / tên khu).
4. Tiêu đề `<h1>` (bậc Tiêu đề trang).
5. Phụ đề (bậc Metadata) — vd "Đã học 0/3 buổi", "T6, 30/10 · 19:30 – 22:30".
6. Chip trạng thái.
7. Hàng tab (§3.5).

Icon cạnh tiêu đề: bỏ ở Thẻ đầu trang (mẫu không có), **trừ** `/dang-nhap` (icon `LogIn` cạnh "Đăng nhập").

### 3.3. Chip trạng thái
Bo pill, đệm 4/10, Inter Medium 12. Năm sắc thái: Trung tính (`--surface-muted`/`--text-tertiary`), Thông tin
(`--primary-soft`/`--primary`), Thành công, Cảnh báo, Nguy hiểm (nền `-soft`, chữ bậc đậm). Nhãn + sắc thái vẫn lấy từ
`lib/status.ts` (`Badge` không tự chọn chữ). Luôn có chữ (BB-2).

### 3.4. Chip vai
Bo 6, đệm 3/8, bậc Eyebrow (HOA). Học viên: `--primary-soft`/`--primary`. Giảng viên: `--surface-muted`/`--brand-navy`.
Quản trị: `--brand-navy`/trắng. **Không** dùng màu trạng thái (warning…) cho vai. Dùng ở thanh trên.

### 3.5. Hàng tab trong thẻ đầu trang
Viên thuốc (pill) cao ≥ 44: chọn = nền `--brand-navy` chữ trắng; chưa chọn = viền `--border-strong`, nền trắng. Hàng
**xuống dòng** khi hẹp, không cắt chữ (Control chốt 25/10 ở P1-D: ở 390 cuộn ngang làm cụt viên "Thêm"). Mục dư gom vào "Thêm ▾" (menu). Giữ hành vi `CohortTabs` (`?the=`, phím mũi tên,
`role=tab`, link ngoài tablist).

### 3.6. EmptyState
Khối trong thẻ, căn trái, nền `--bg`, bo `--radius` (12), đệm 16: tiêu đề (Inter SemiBold 14, `--text`) + mô tả (bậc
Nội dung nhỏ, `--text-secondary`), hành động tuỳ chọn. Thay mọi kiểu "rỗng" đang có (căn giữa không thẻ, chữ trơn).

### 3.7. Dòng buổi
Một hàng bấm được cả hàng (link tới trang buổi khi có): trái = "Buổi N" (Inter SemiBold 14) + dòng ngày giờ (bậc
Metadata, mẫu §2.2); phải = chip trạng thái (tuỳ màn) + chevron. Tên buổi không lặp "Buổi 1 · Buổi 1" (giữ luật A6).

### 3.8. Button
Giữ `components/ui/button.tsx`. Nút chính mobile full width cao 52 (`size="lg"`). Nút Google = variant `google` +
`GoogleLogo`. Nút "Vào lớp học" khi chưa mở: `<button disabled>` + câu nói giờ mở ngay dưới (giữ `SPEC-web-ui §4.2.2`).

## 4. Đăng nhập — `/dang-nhap` (`76:575`) và `/dang-nhap/loi` (`76:587`)
- Một thẻ trắng giữa màn (Card Thường, đệm 24, rộng tối đa 358 trên mobile), nền trang `--bg`.
- `/dang-nhap`, trong thẻ, căn giữa: `Logo` → `<h1>` icon `LogIn` + "Đăng nhập" → câu "Học viên, giảng viên và quản
  trị dùng chung trang này." → nút Google (`variant="google" size="lg"`) → "Dùng đúng email đã đăng ký chương
  trình." → link "Chính sách quyền riêng tư" (giữ điều kiện `CHINH_SACH_CONG_BO`). Lỗi gọi đăng nhập hiện trong thẻ.
  Chữ giữ nguyên như code.
- `/dang-nhap/loi`, trong thẻ: `Logo` → `<h1>` "Chưa đăng nhập được" (không icon) → câu theo mã lỗi
  (`thongDiepLoiDangNhap`, giữ nguyên) → nút chính "Đăng nhập lại" (`size="lg"`) → dòng "Vẫn lỗi? Nhắn đội ngũ
  HNCA." (bậc Nội dung nhỏ, chữ trơn, không link).

## 5. Học viên

### 5.1. Trang chủ lớp `/lop-cua-toi/[cohortId]`
Mobile `69:6`; desktop có Bé Thông `73:653`; desktop không Bé Thông `84:518`.

**Thứ tự thẻ (mobile, và thứ tự DOM):**
1. **Thẻ đầu trang**: "Chào {cách gọi}" · eyebrow "Lớp của tôi" · tiêu đề `cohort.title` · phụ đề "Đã học X/Y buổi"
   (lớp tự học: thanh `CourseProgress` thay phụ đề) · chip từ `myCohortBadge` (luật A2). **Bỏ ảnh bìa
   `CourseCover` strip** ở trang này.
2. Khảo sát (`SurveyCard`) và học bù (`HocBuList`) nếu có — mỗi cái là thẻ theo §3.1.
3. **Thẻ JIT** (`DynamicPrimaryCard`, Card Nổi bật): eyebrow (chữ hiện tại của từng trạng thái, ví dụ "Buổi tiếp
   theo") → tiêu đề thẻ (tên buổi / tên bài) → với buổi: giờ bậc Số chính, ngày dòng dưới → nút chính → câu phụ. Bỏ
   dải màu `Eyebrow` và icon cạnh tiêu đề/giờ/ngày. Đủ 9 trạng thái cùng một khung; chữ và logic giữ nguyên.
4. **Bé Thông** (`AssistantSlot`) — chỉ khi `me.duoc_hoi_be_thong !== false`. Card Thường, tiêu đề thẻ "Bé Thông", bỏ
   dải màu xanh. Nội dung, chip gợi ý, ô hỏi, "Mở Bé Thông" giữ nguyên.
5. **Việc cần làm** (Card Thường, tiêu đề "Việc cần làm"): rỗng dùng EmptyState §3.6. Giữ link "Xem tất cả".
6. **Sắp tới** (lớp trực tiếp): ≤ 3 Dòng buổi kế tiếp (đã loại buổi trong thẻ JIT — giữ luật `SPEC-web-ui §4.2.3`),
   link "Xem lịch học →", câu múi giờ §2.2 ở chân thẻ. Lớp tự học: thẻ "Nội dung khoá học" (`LessonStatusList`) như cũ,
   chỉ đổi kiểu thẻ.

**Desktop (từ `lg`):** Thẻ đầu trang trải hết bề ngang, dưới là lưới hai cột.
- **Có Bé Thông** (`73:653`): trái = JIT → Việc cần làm → Lịch học; phải = Bé Thông cao bằng cả cột trái (giữ
  `HomeGrid`/`HomeAssistantCell`), có "Các cuộc trò chuyện trước", chip gợi ý, ô hỏi + nút đính kèm ở đáy (như
  `AssistantPanel` hiện có).
- **Không Bé Thông** (`84:518`): hàng 1 = JIT ‖ Lịch học (hai cột bằng nhau); hàng 2 = Việc cần làm trải hết bề
  ngang. Không để trống cột phải, **không hiện chữ giải thích vì sao không có Bé Thông**.
- Thẻ lịch ở desktop có tiêu đề **"Lịch học của lớp"** và gồm cả buổi trong thẻ JIT với chip "Buổi tiếp theo" (sắc thái
  Thông tin), tối đa 5 buổi kế tiếp, link "Xem lịch học →", câu múi giờ ở chân. Mobile giữ "Sắp tới" như mục 6. Hai bản
  render bằng CSS (`lg:hidden` / `hidden lg:block`), không đọc kích thước màn bằng JS.
- Điều kiện chọn bố cục dùng **cùng một nguồn** với `AssistantSlot` (`me.duoc_hoi_be_thong`), qua một hàm chung —
  không chép điều kiện ra hai nơi. Cờ này tính theo người (bật nếu có lớp cho hỏi), không theo từng lớp; giữ như API.

### 5.2. Trang buổi `/lop-cua-toi/[cohortId]/buoi/[sessionId]` (`70:119`)
Từ chữ trơn thành các thẻ, theo thứ tự:
1. Thẻ đầu trang: `← Lịch học` · eyebrow tên lớp · tiêu đề "Buổi N" · phụ đề ngày giờ §2.2 · chip trạng thái buổi.
2. **Vào lớp** (Card Nổi bật, eyebrow "Vào lớp", tiêu đề hình thức học — "Học trực tuyến"/địa điểm theo dữ liệu đang
   có): nút "Vào lớp học" + câu giờ mở. Buổi đã qua: thẻ này thành Card Thường không nút (giữ logic hiện có).
3. **Để hoàn thành buổi này**: mỗi điều kiện còn thiếu/đã đạt một dòng: tên điều kiện (chữ hiện có sau A3, vd "Điểm
   danh buổi học") + chip "Chưa" (Trung tính) / "Đã xong" (Thành công). Thay dòng "Còn: …". Chỉ dùng dữ liệu tiến độ
   đang fetch.
4. **Nội dung buổi**: nội dung hiện có (`FormattedText`, bài về nhà…); chưa mở ⇒ EmptyState "Nội dung chưa mở".
5. **Ghi hình và phụ đề**: câu hiện có + link chính sách.
Mọi khối khác đang có ở trang (bài tập, xem lại video, địa điểm offline, khảo sát…) giữ nguyên nội dung, mỗi khối là
một thẻ.

### 5.3. Hồ sơ `/ho-so` (`70:303`)
- Thẻ đầu trang: tiêu đề "Hồ sơ".
- Thẻ "Thông tin cá nhân": Họ tên, Email (chỉ đọc); ô Số điện thoại có placeholder `VD: 0912 345 678` + câu dưới ô
  "Dùng để liên kết Zalo với tài khoản học (xem thẻ Zalo)."; Danh xưng = 3 ô bằng nhau một hàng (Anh · Chị · Chưa
  chọn), ô đang chọn có nền `--primary-soft` + viền `--primary` + chữ `--primary` (không chỉ đổi màu chữ); nút "Lưu
  hồ sơ" Primary full width cao 52.
- Thẻ "Zalo": chip "Đã liên kết"/"Chưa liên kết" + câu hướng dẫn (chưa liên kết): "Để hỏi Bé Thông và nhận nhắc lịch
  qua Zalo: mở Zalo OA của HNCA, nhắn số điện thoại đã đăng ký học. Liên kết xong, trạng thái ở đây đổi thành “Đã liên
  kết”." Không hiện mã Zalo thô.
- Áp cho cả hồ sơ giảng viên/quản trị (cùng route).
- Tab dưới không sáng mục nào ở `/ho-so`.

### 5.4. Các màn học viên khác
`/lop-cua-toi`, `lich-hoc`, `bai-tap`, `bai-tap/[id]`, `khao-sat`, `/thong-bao`, `/khoa-hoc`, chính sách: theo §1–§3
(thẻ đầu trang, thẻ cho từng khối, Dòng buổi, EmptyState, mẫu ngày giờ). Không đổi nội dung.

## 6. Giảng viên

### 6.1. `/giang-vien` (`71:271`)
Thẻ đầu trang (Chào · eyebrow "Giảng viên" · "Tổng quan") → **Buổi dạy tiếp theo** (Card Nổi bật duy nhất: tiêu đề
"Buổi N", dòng "mã lớp · tên lớp", giờ bậc Số chính, "T7, 24/10 · N học viên", một nút chính) → **Cần xử lý**
(EmptyState khi rỗng) → **Sắp tới** (Dòng buổi "Buổi N · mã lớp", không chip) → **Hỏi Bé Thông** (Card Thường, bỏ dải
xanh; chỉ khi đang hiện như hiện nay). Thứ tự này là ý mới đã duyệt (buổi dạy lên trước "Cần xử lý").

### 6.2. `/giang-vien/lop` (`71:538`)
Thẻ đầu trang ("Lớp tôi dạy" + phụ đề đếm lớp theo trạng thái). Mỗi lớp một thẻ bấm được cả thẻ: eyebrow mã lớp ·
tiêu đề tên lớp (xuống dòng, không cắt) · metadata "Bắt đầu T3, 20/10 · 0/10 học viên" một dòng · chip trạng thái dưới
tên · chevron. Bỏ link "Xem lịch buổi". Lớp lưu trữ gom vào một dòng cuối "Đã lưu trữ (N lớp)" + "Xem" (mở rộng tại
chỗ). **Bỏ dòng "Vai của anh/chị: …"** ở khu giảng viên (ý mới đã duyệt; sửa `SPEC-web-ui-staff §5.1`).

### 6.3. `/giang-vien/[cohortId]` (`71:1242`)
- Thẻ đầu trang: `← Lớp tôi dạy` · eyebrow mã lớp · tên lớp · phụ đề "9 buổi · T3, 20/10 – T7, 07/11" · hàng tab §3.5
  (tab hiện có; mục thứ 3 trở đi vào "Thêm ▾").
- **Thiếu nhân sự**: MỘT khối cảnh báo (nền `--warning-soft`, eyebrow `--warning`) thay chip "Thiếu …" lặp ở từng buổi;
  chỉ hiện khi có buổi thiếu; câu đếm theo dữ liệu thật.
- Hai thẻ **Đã diễn ra** / **Sắp tới**, mỗi buổi một Dòng buổi (chip trạng thái theo `sessionBadgeAt`). "Sắp tới" hiện
  3 buổi + "Xem thêm N buổi →". Chân thẻ: câu tự mở + múi giờ.
- Địa điểm, link phòng, "Tự mở lúc…", check-in, recording: xem §9 mục 1.

## 7. Quản trị

### 7.1. Điều hướng quản trị — tab dưới 4 mục (`72:1701`)
Tổng quan (`/quan-tri`) · Lớp · Học viên · Hệ thống; mục đang ở luôn sáng đúng. Hồ sơ vào menu ☰ (AccountMenu).
- Học viên: đơn website (`/quan-tri/don-website`), học viên chưa gán lớp, liên kết Zalo (`/quan-tri/zalo`).
- Hệ thống: nhóm Zalo (`/quan-tri/nhom-zalo`), lượt dùng Bé Thông (`/quan-tri/usage-agy`), khoá học, kiến thức chung.
- Trang chủ quản trị bỏ hàng nút tắt và hàng tab "Tổng quan/Khoá học/Kiến thức chung" ở đầu trang.
- Xem §9 mục 2 trước khi làm (route mới).

### 7.2. `/quan-tri` Tổng quan (`72:1701`)
Thẻ đầu trang (eyebrow "Quản trị" · "Tổng quan") → **Cần chú ý** (Học viên chưa được gán lớp: chip "N học viên"
Cảnh báo + tên + "Gán lớp →"; Đơn website cần xử lý: chip "N đơn") → **Buổi trong 7 ngày tới** → **Điểm danh 7 ngày
qua**; rỗng dùng EmptyState. Số trơ "3" thành chip.

### 7.3. `/quan-tri/[cohortId]` (`72:1306`, `72:1455`)
- Thẻ đầu trang: `← Lớp` · eyebrow mã lớp · tên lớp · phụ đề "0/10 học viên · 9 buổi · T3, 20/10 – T7, 07/11" · chip
  trạng thái lớp · tab **Buổi học · Nhân sự · Cài đặt · Thêm ▾** (Thêm = Tài liệu Bé Thông, Khảo sát…).
- **Buổi học**: khối cảnh báo Thiếu nhân sự + nút Secondary "Phân công nhân sự" (chuyển tab Nhân sự); thẻ "Buổi học"
  = Dòng buổi cho mọi buổi + chân thẻ. Không bày ô chọn nhân sự / hạn nộp / mở buổi trong danh sách (xem §9 mục 1).
- **Nhân sự**: "Bước 1 · Nhân sự mặc định của lớp" (3 ô chọn + nút chính **"Lưu và áp cho N buổi"** = gọi tuần tự
  `PUT staffing-defaults` rồi `POST staffing-defaults/apply`; lưu được mà áp lỗi ⇒ báo rõ "Đã lưu mặc định, chưa áp
  được cho các buổi" + cho thử lại; câu "Chỉ áp cho buổi chưa phân công riêng…"); "Bước 2 · Tuỳ chọn · Phân công riêng
  từng buổi" = Dòng buổi "T3, 20/10 · Chưa phân công", 4 buổi + "Xem thêm". "Thêm người vào lớp" nằm dưới mục mặc định.
- **Cài đặt**: link nhóm Zalo, cho phép hỏi Bé Thông (component hiện có).

## 8. Thanh trên
Chip vai §3.4 cạnh logo. Desktop: tên người dùng + "Đăng xuất" bên phải (như mẫu). Không đổi hành vi.

## 9. Chỗ mẫu cần thứ chưa có — KHÔNG tự làm, chờ Panda

1. **Trang buổi cho staff.** Mẫu GV/QT chuyển địa điểm, link phòng, giờ tự mở, check-in, recording, hạn nộp, "Mở buổi
   ngay" vào "trang buổi" — màn này **chưa vẽ, chưa có route**. Panda chốt 25/10: **vẽ trang riêng** trong Figma rồi làm ở
   PR riêng (P1-F). Cho tới đó P1-D/P1-E giữ nguyên các form trong từng buổi ở danh sách, chỉ đổi khung và chữ.
2. **Bốn mục tab dưới quản trị** — Panda chốt 25/10: ba route mới. `/quan-tri` = Tổng quan; `/quan-tri/lop` = danh sách
   lớp (dời từ `/quan-tri`); `/quan-tri/hoc-vien` = trang link (Đơn website, Liên kết Zalo); `/quan-tri/he-thong` = Nhóm
   Zalo, Lượt dùng Bé Thông + Khoá học, Kiến thức chung (dời từ tab ở `/quan-tri`). Chỉ là trang gom, không dữ liệu/API
   mới. Làm ở P1-E.
3. Id thô nhóm Zalo / mã Zalo thô ở trang quản trị: mẫu chưa vẽ ⇒ ngoài Phase 1.
4. Thẻ "Đang diễn ra"/"Buổi trong 7 ngày tới" ở `/quan-tri` báo rỗng sai (không job chuyển trạng thái lớp): lỗi dữ liệu,
   ngoài phạm vi giao diện.

## 10. Chia PR

| PR | Phạm vi | Màn |
|---|---|---|
| **P1-A** | Component chung §3 + mẫu ngày giờ §2.2 + tám bậc chữ §2.1 + đăng nhập §4 | `/dang-nhap`, `/dang-nhap/loi` |
| **P1-B** | Trang chủ lớp học viên, hai bố cục desktop §5.1 | `/lop-cua-toi/[id]` |
| **P1-C** | Trang buổi §5.2, hồ sơ §5.3, các màn học viên còn lại §5.4, thanh trên §8, lời chào + chính tả §2.3 | khu học viên + chung |
| **P1-D** | Giảng viên §6 + danh sách buổi/lớp staff dùng chung | `/giang-vien/*` |
| **P1-E** | Quản trị §7 (kèm §9 mục 2: ba route gom) | `/quan-tri/*` |
| **P1-F** | Trang buổi staff (§9 mục 1) — chờ Panda vẽ mẫu | chưa có route |

Mỗi PR: thợ Claude Sonnet, review Claude Opus, cổng §11. Không merge khi Panda chưa duyệt.

## 11. Nghiệm thu chung
- `bash scripts/verify.sh` (L2c: không hex ngoài `globals.css`, không tím…) + các bước job `web` của `ci.yml`
  (lint, typecheck, test, `next build`) trên Node 22.
- Test render cho từng màn chạm: thẻ đầu trang có `<h1>`, không còn dải eyebrow màu (`SectionCard`/`Eyebrow` cũ), chữ
  ngày giờ đúng mẫu §2.2 (gồm ca khác năm), EmptyState đúng khối.
- Trang chủ lớp: test hai nhánh `duoc_hoi_be_thong` true/false — false ⇒ không có `aside` Bé Thông và lưới dùng bố cục
  `84:518`; true ⇒ có Bé Thông. Mutation: đảo điều kiện ⇒ test đỏ.
- Đo trên trình duyệt (Orca, localhost) ở 390 và 1280: không chữ nào nằm thẳng trên nền `--bg`; chụp ảnh đối chiếu
  với PNG ở `.ai/figma-phase1/`, đính kèm báo cáo thợ.
- Không đổi file ngoài `apps/web/**` và tài liệu `.ai/` liên quan.
