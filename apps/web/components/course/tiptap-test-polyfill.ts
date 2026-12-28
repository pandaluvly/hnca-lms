/**
 * Polyfill BẮT BUỘC cho MỌI test dựng `SubmissionEditor` (`SubmissionEditor.tsx`, DR
 * `.ai/DR-web-hoc-vien-v1.md` §9 D26, Plan H task H3) — gọi MỘT LẦN trước khi render. Dùng bởi
 * `SubmissionEditor.spec.tsx` và `AssignmentSection.spec.tsx`.
 *
 * KHÔNG đặt trong `test/kit.tsx` (hạ tầng test dùng chung của cả package) — Task H3 chỉ được sửa
 * `apps/web/components/**`/`apps/web/app/**`/`apps/web/lib/**` (Allowed scope, `.ai/PLAN-web-hoc-
 * vien-H.md`); polyfill này CHỈ hai spec trong `components/course/` cần, nên đặt ngay tại đây.
 *
 * jsdom KHÔNG cài `Range.prototype.getClientRects`/`getBoundingClientRect` LẪN
 * `Document.prototype.elementFromPoint` (đo cả ba: `undefined`, khác `Element.prototype` đã có sẵn
 * hai cái đầu). ProseMirror gọi `getClientRects`/`getBoundingClientRect` vô điều kiện mỗi khi một
 * transaction đổi selection (`EditorView.dispatch` → `updateStateInner` → `scrollToSelection` →
 * `coordsAtPos`), NÉM `TypeError` làm transaction đó bị BỎ DỞ GIỮA CHỪNG — đo được: gõ
 * `"a{Shift>}{Enter}{/Shift}b"` mà THIẾU polyfill này chỉ còn lại "a" trong tài liệu (React vẫn
 * "chạy xong" không lỗi gì lộ ra ngoài `act()`, nội dung gõ sau đó lặng lẽ biến mất). Thiếu
 * `elementFromPoint` thì không mất chữ (ProseMirror tự rơi về nhánh dự phòng), nhưng in ra
 * `TypeError` ồn ào ở mỗi `mousedown` (`userEvent.type`/`.click` đều bắn `mousedown` trước) — vá luôn
 * cho log test sạch.
 *
 * Idempotent (kiểm `typeof ... === "function"` trước khi ghi) — gọi nhiều lần/nhiều spec không sao.
 */
export function patchProseMirrorRangeRects(): void {
  const rangeProto = (globalThis as unknown as { Range: { prototype: Record<string, unknown> } }).Range.prototype;
  if (typeof rangeProto.getClientRects !== "function") {
    const rect = () => ({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      toJSON: () => ({}),
    });
    rangeProto.getClientRects = () => Object.assign([rect()], { item: () => rect() });
    rangeProto.getBoundingClientRect = () => rect();
  }
  const doc = globalThis.document as unknown as { elementFromPoint?: () => Element | null };
  if (typeof doc.elementFromPoint !== "function") {
    doc.elementFromPoint = () => null;
  }
}
