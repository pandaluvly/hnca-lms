# Nguồn token

Thư viện Figma **Panda DS — Mẫu** (`gAXpIooe6vAGpVNPFjT4vN`), brand mode `hnca`, màu Sáng (+ Tối, sinh sẵn chưa bật).
Panda DS 1.2.0. Chép nguyên văn từ panda-os commit `eba0de4` (`design-system/tokens/`), ngày chép 16/11/2026; riêng `typography.tokens.json` chép từ commit `cf8403e` (thêm 4 kiểu `reading-*`, thư viện 1.5.0), ngày chép 03/12/2026. Ngày 04/12/2026 chép lại cả chín file từ panda-os commit `e3c0877` để có `color/category/*` (bìa tự dựng của mục Tài liệu); phần Sáng chỉ thêm token mới (`category`, `data`, `primary/on-inverse`, kích cỡ cửa sổ/bảng), không đổi giá trị token cũ. **Không sửa tay JSON.**

Chín file chép: `primitive.tokens.json`, `brand/hnca.tokens.json`, `color/light.tokens.json`, `color/dark.tokens.json`,
`number.tokens.json`, `typography.tokens.json`, `effect.tokens.json`, `motion/default.tokens.json`, `motion/reduced.tokens.json`.
`blur.*` có ở cả `number` và `effect` với cùng giá trị; `gen-tokens` chỉ chấp nhận trùng tên khi giá trị y hệt.

## Cập nhật khi thư viện đổi
```bash
# từ thư mục gốc repo hnca; PANDA_OS = đường dẫn panda-os, COMMIT = commit token mới
cd apps/web/design-tokens
for f in primitive.tokens.json brand/hnca.tokens.json color/light.tokens.json color/dark.tokens.json number.tokens.json \
         typography.tokens.json effect.tokens.json motion/default.tokens.json motion/reduced.tokens.json; do
  git -C "$PANDA_OS" show "$COMMIT:design-system/tokens/$f" > "$f"
done
cd .. && node scripts/gen-tokens.mjs   # ghi lại app/tokens.generated.css + lib/tokens.generated.ts
```
Rồi sửa dòng commit + ngày ở file này. Cổng V-9 của `scripts/verify-design.sh` (`node scripts/gen-tokens.mjs --check`)
đỏ nếu file sinh lệch nguồn.
