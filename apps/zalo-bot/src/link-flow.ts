/**
 * Cụm ký tự trông như một SĐT trong tin: có thể mở đầu bằng `(`/`+`, sau đó chữ số xen khoảng
 * trắng, dấu chấm, dấu gạch, dấu ngoặc.
 */
const PHONE_CLUSTER = /[(+]*\d[\d\s.()-]*\d/g;

/**
 * Chuẩn hoá một cụm về SĐT nội địa (cùng luật `normalizeZaloPhone` của api), hoặc `null` khi cụm
 * không giống SĐT VN. Có `+` thì phải là `+84`; `0084…` và `84…` đổi thành `0…`;
 * `+84 (0) …` bỏ số `0` thừa. Kết quả: `0` + 9–10 chữ số.
 */
function normalizeCluster(cluster: string): string | null {
  const plusCount = (cluster.match(/\+/g) ?? []).length;
  if (plusCount > 1 || (plusCount === 1 && !/^\(?\+/.test(cluster))) return null;
  let digits = cluster.replace(/\D/g, "");
  if (plusCount === 0 && /^0084\d{9}$/.test(digits)) digits = digits.slice(2);
  if (plusCount === 1 && /^840\d{9}$/.test(digits)) digits = `84${digits.slice(3)}`;
  if (plusCount === 1 && !/^84\d{9}$/.test(digits)) return null;
  if (/^84\d{9}$/.test(digits)) digits = `0${digits.slice(2)}`;
  return /^0\d{9,10}$/.test(digits) ? digits : null;
}

/**
 * Tìm SĐT trong tin học viên gửi bot, kể cả khi có chữ đi kèm ("sđt của mình là 0901.234.567 nha").
 * Chữ số và dấu full-width được đổi về ASCII trước. Trả SĐT dạng `0…` khi tin có đúng một số
 * (nhắc lại cùng một số, kể cả viết dạng khác, vẫn tính là một); không có số nào hoặc có từ hai số khác nhau ⇒ `null`.
 */
export function extractPhoneCandidate(text: string): string | null {
  const clusters = text.normalize("NFKC").match(PHONE_CLUSTER) ?? [];
  const candidates = new Set<string>();
  for (const cluster of clusters) {
    const candidate = normalizeCluster(cluster.trim());
    if (candidate !== null) candidates.add(candidate);
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}
