/**
 * Parser cookie tối giản — tránh kéo thêm dependency `cookie-parser` chỉ để
 * đọc một session cookie. KHÔNG dùng cho việc SET cookie (Better Auth thật
 * tự lo phần đó khi được wire).
 */
export function parseCookieHeader(
  header: string | undefined,
): Record<string, string> {
  if (!header) return {};

  const result: Record<string, string> = {};
  for (const part of header.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = value;
    }
  }
  return result;
}
