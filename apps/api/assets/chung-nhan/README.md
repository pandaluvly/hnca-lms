# Ảnh nền và chữ ký của giấy chứng nhận

PDF chứng nhận (mẫu moi-1) có hai loại ảnh riêng của nơi cấp: ảnh nền và chữ ký người ký. Hai loại này **không nằm
trong repo**. API đọc chúng từ bucket R2 của chính API (`R2_BUCKET_NAME`), trong vùng `chung-nhan/tai-san/`, mỗi lần
cấp chứng nhận (`src/modules/chung-nhan/chung-nhan-tai-san.ts`).

| Trên R2 | Nội dung |
|---|---|
| `chung-nhan/tai-san/tai-san.json` | Danh sách: file nền và chữ ký theo người ký |
| `chung-nhan/tai-san/<file nền>` | JPEG, khổ A4 ngang (vd 4677 × 3307) |
| `chung-nhan/tai-san/<file chữ ký>` | PNG nền trong suốt, đã thu về cỡ ô ký |

`tai-san.json`:

```json
{
  "nen": "nen.jpg",
  "chu_ky": {
    "12": { "ho_ten": "Nguyễn Văn A", "file": "chu-ky/12.png" }
  }
}
```

- Khoá của `chu_ky` là `he_thong.nguoi_dung.id` của người ký (`lead_trainer` của lớp). Chữ ký chỉ được đặt khi cả id
  lẫn họ tên khớp người ký trong lớp, để DB khác (dev, test) có cùng id mà khác người thì không mang nhầm chữ ký.
- Đường dẫn file là tương đối trong `chung-nhan/tai-san/`, không có `..`.
- Không có `tai-san.json` trên R2: API dùng `nen-mau.jpg` trong thư mục này (nền có chữ MAU) và không đặt chữ ký,
  kèm một dòng cảnh báo trong log. Bản clone chạy được ngay theo cách này.
- Có `tai-san.json` mà thiếu file nó nêu, hoặc JSON sai dạng: cấp chứng nhận báo lỗi, không cấp bản nào.
- Chứng nhận đã cấp lưu nguyên PDF trong DB, nên đổi ảnh trên R2 chỉ ảnh hưởng chứng nhận cấp sau đó.

Đặt ảnh lên R2 (ví dụ bằng `wrangler`, thay `<bucket>`):

```bash
wrangler r2 object put <bucket>/chung-nhan/tai-san/nen.jpg --file nen.jpg --content-type image/jpeg --remote
wrangler r2 object put <bucket>/chung-nhan/tai-san/chu-ky/12.png --file 12.png --content-type image/png --remote
wrangler r2 object put <bucket>/chung-nhan/tai-san/tai-san.json --file tai-san.json --content-type application/json --remote
```

Đặt `tai-san.json` sau cùng: API chỉ chuyển sang ảnh thật khi thấy file này.

Chuẩn bị ảnh chữ ký: tách nền (độ trong suốt tính từ độ sáng điểm ảnh, bỏ điểm mờ dưới 12 %), cắt sát nét, tô một màu
mực `#18181c`, rồi thu về cỡ ô ký ở 400 dpi với hệ số `k = min(578 × 0,95 / rộng, 95 × 4677/1400 / cao)` (LANCZOS);
khi `k < 0,35` nới kênh alpha bằng MaxFilter 3 × 3 để nét không mảnh đi.
