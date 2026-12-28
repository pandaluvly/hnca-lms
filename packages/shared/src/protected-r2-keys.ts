// Object R2 không bao giờ được xoá bằng code: bản ghi buổi học Zoom giữ vĩnh viễn (`.ai/DC-zoom-buoc-1.md` nghiệm thu 14),
// chỉ Panda xoá tay khi cần. Mọi hàm xoá object R2 của API và worker gọi hàm này TRƯỚC khi gửi lệnh xoá.

export const PROTECTED_R2_KEY_PREFIXES: readonly string[] = ["zoom-recordings/"];

export class ProtectedR2KeyError extends Error {
  constructor() {
    super("R2: từ chối xoá object thuộc vùng được bảo vệ (zoom-recordings/).");
    this.name = "ProtectedR2KeyError";
  }
}

export function isProtectedR2Key(key: string): boolean {
  const normalized = key.replace(/^\/+/, "");
  return PROTECTED_R2_KEY_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** Ném `ProtectedR2KeyError` nếu BẤT KỲ khoá nào thuộc vùng được bảo vệ; không xoá gì khi có một khoá như vậy. */
export function assertNoProtectedR2Keys(keys: readonly string[]): void {
  if (keys.some(isProtectedR2Key)) throw new ProtectedR2KeyError();
}
