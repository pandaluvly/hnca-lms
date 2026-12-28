# SPEC: khung "Sẵn sàng khai giảng" trên `/quan-tri/[cohortId]`

Panda duyệt hướng ngày 10/11 (việc A, `.ai/CHECKPOINT-2026-11-10-tra-cuu-cn-va-ban-giao-dem.md`). Rủi ro 🟡: chỉ đọc,
không đổi schema, không ghi DB.

## Vấn đề
Trước khai giảng, quản trị phải tự nhớ một loạt việc. Thiếu một việc thì hậu quả lộ ra muộn. Ví dụ ở NC-K01:
- cả 9 buổi bật cờ bài tập bắt buộc mà không buổi nào có bài, nên chứng nhận sẽ báo thiếu bài;
- lớp còn `draft`, nên site bán khoá đỗ đơn với lỗi `cohort_not_enrollable`.

## API: `GET /v1/cohorts/:id/san-sang-khai-giang`
- Chỉ vai **quản trị**, cùng cổng với các route quản trị lớp khác. Không đủ quyền thì trả cùng mã lỗi các route đó đang dùng.
- Lớp không tồn tại → 404 theo quy ước hiện có.
- Trả về:
  `{ data: { da_bat_dau: boolean, muc: Array<{ ma, trang_thai: "dat" | "thieu" | "luu_y", so_luong?: number, buoi?: number[] }> } }`
  - `buoi` là số thứ tự buổi (bắt đầu từ 1, theo ngày, chỉ tính buổi chưa huỷ).
  - `da_bat_dau` = buổi chưa huỷ đầu tiên đã tới giờ.
- Danh sách `ma` là tập đóng, thứ tự cố định:

| `ma` | `thieu` khi | `luu_y` khi |
|---|---|---|
| `mo_ghi_danh` | lớp ở trạng thái `draft` | — |
| `lich_buoi` | lớp không có buổi chưa huỷ nào | — |
| `giang_vien` | không có `trainer_assignments` vai `lead_trainer` | — |
| `phu_trach_buoi` | có buổi chưa huỷ chưa có người phụ trách (`buoi`, `so_luong`) | — |
| `zoom` | lớp `delivery_mode = 'live'`, chưa bật Zoom tự động, **và** có buổi chưa huỷ chưa có phòng Zoom (`buoi`). Lớp `delivery_mode = 'self_paced'` luôn `dat`. `delivery_mode` chỉ nhận hai giá trị này (`chk_cohort_delivery_mode`, `NOT NULL`) | — |
| `nhom_zalo` | lớp chưa có link mời nhóm Zalo | — |
| `bai_tap` | có buổi chưa huỷ bật `bai_tap_bat_buoc` mà bài học không có bài tập (`buoi`). Cùng điều kiện `bat_buoc_nop_bai` của chứng nhận | — |
| `khao_sat` | học viên lớp này không nộp được khảo sát cuối khoá: khoá không có form khảo sát (`surveyFormForCourseSlug` rỗng), hoặc form chưa có bản `v1` `published`, hoặc `form_assignments` của lớp có `is_active = false` (học viên vẫn mở xem được nhưng `submit` bị chặn). Dòng `form_assignments` được `KhaoSatService` tự tạo lần đầu có người mở, nên **chưa có dòng không phải là thiếu** | — |
| `tai_lieu_tro_ly` | — | khoá và lớp đều chưa có tài liệu cho trợ lý AI |

Thợ phải đo ra cột và bảng thật cho từng mục: phụ trách buổi, Zoom tự động, phòng Zoom, link Zalo, tài liệu.
- Ưu tiên tái dùng hàm hoặc câu SQL đã có.
- Riêng `bai_tap` phải dùng chung **đúng** định nghĩa với `chung-nhan.service.ts`, không viết lệch.
- Thêm route thì sửa bảng route trong `docs/spec/SPEC-web.md`, vì test đọc thẳng bảng đó.

## Web
- Khung "Sẵn sàng khai giảng" nằm **trên hàng thẻ** của `/quan-tri/[cohortId]`, và chỉ ở trang quản trị: `/giang-vien` không có.
- **Ẩn** khi `da_bat_dau = true`.
- Mỗi mục:
  - một dòng có biểu tượng **và** chữ trạng thái: "Đã xong", "Còn thiếu", "Lưu ý". Không truyền tin chỉ bằng màu;
  - một câu nêu việc cụ thể, ví dụ "Buổi 1, 2, 3 bật bài tập bắt buộc nhưng chưa có bài";
  - link tới chỗ sửa, nếu chỗ đó là một thẻ của trang thì chuyển sang thẻ đó.
- Tiêu đề kèm đếm: "Còn 3 việc trước khai giảng". Đủ hết thì hiện "Lớp đã sẵn sàng khai giảng" và thu gọn danh sách.
- Có trạng thái loading và error kèm nút thử lại, dùng component sẵn có.
- Typography chỉ dùng `hn-*`, màu dùng token. Kiểm ở 390, 768 và 1440. Biểu tượng tiêu đề phải khớp `heading-icons.spec`.

## Test
- **API, DB thật:** mỗi `ma` một ca đạt và một ca thiếu. Thêm:
  - buổi đã huỷ không bị tính;
  - `da_bat_dau` ở hai phía mốc giờ;
  - không phải quản trị thì bị từ chối.
- **Web:**
  - render đủ ba trạng thái;
  - khung ẩn khi `da_bat_dau`;
  - chữ trạng thái có mặt, không chỉ có màu.
