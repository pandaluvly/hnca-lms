import { useEffect, useState } from "react";
import { ApiError, getStaffCohortSessions, getStaffCohorts } from "@/lib/api";
import { laQuanTri } from "@/lib/roles";
import type { MeProfile, StaffCohort, StaffCohortSession } from "@/lib/schemas";
import { meAsSettled, type ShellSession } from "@/lib/shell-session";

/** Nhịp đồng hồ của màn staff — đủ để "buổi đã kết thúc" tự đúng theo thời gian thật, không cần F5. */
const CLOCK_TICK_MS = 30_000;

/**
 * Đồng hồ của màn staff. `null` ở khung hình đầu (trước khi effect chạy) để tránh lệch hydration; dữ liệu về sau
 * đó nên thực tế luôn có giá trị.
 */
export function useStaffNow(): Date | null {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Buổi đã kết thúc theo đồng hồ `now` của màn. */
export function buoiDaKetThuc(session: StaffCohortSession, now: Date): boolean {
  return new Date(session.end_time).getTime() <= now.getTime();
}

type StaffCohortView = { cohort: StaffCohort | null; sessions: StaffCohortSession[] };

/**
 * Ba lời gọi của mọi màn staff về MỘT lớp: danh sách buổi (R-39), metadata lớp (R-16 — R-39 không trả
 * `code`/`title`/`timezone`) và `me` của shell. Chạy song song; việc CHỌN LỖI NÀO THẮNG là tuần tự và tường minh
 * (`nemTheoThangUuTien`). Có `cau.congVai` thì `me` hỏng thành lỗi gốc; không có thì `null`.
 *
 * `getStaffCohorts()` đi hết cursor: một lớp nằm ở trang thứ hai của R-16 mà client dừng ở trang đầu sẽ mất tiêu
 * đề và rơi về múi giờ máy, tức hiện sai giờ mà không báo lỗi.
 */
export async function taiLopStaff(
  cohortId: string,
  session: ShellSession,
  cau: { phamVi: string; vai: string; congVai?: string },
): Promise<StaffCohortView> {
  // `allSettled`, KHÔNG phải `all`: `Promise.all` reject theo lời gọi nào hỏng TRƯỚC, nên khi hai nhánh cùng hỏng
  // thì nhánh nào thắng là do đua timing, không theo thang ưu tiên §5.2.
  const [cohortsKq, sessionsKq] = await Promise.allSettled([getStaffCohorts(), getStaffCohortSessions(cohortId)]);
  const meKq = meAsSettled(session, cau.congVai !== undefined);

  nemTheoThangUuTien(meKq, cohortsKq, sessionsKq, cau);

  // Tới đây R-39 chắc chắn thành công (mọi nhánh hỏng đã ném ở trên).
  const sessions = (sessionsKq as PromiseFulfilledResult<StaffCohortSession[]>).value;
  const cohorts = cohortsKq.status === "fulfilled" ? cohortsKq.value : [];
  return { cohort: cohorts.find((c) => c.id === cohortId) ?? null, sessions };
}

/**
 * THANG ƯU TIÊN §5.2, cài đặt TƯỜNG MINH — thứ tự ở đây LÀ hợp đồng.
 *
 * Đọc từ trên xuống, ném ở nhánh đầu tiên khớp. Viết thành một hàm riêng để thứ
 * tự nhìn thấy được, thay vì nằm ẩn trong hành vi reject của `Promise.all`.
 */
function nemTheoThangUuTien(
  meKq: PromiseSettledResult<MeProfile | null>,
  cohortsKq: PromiseSettledResult<StaffCohort[]>,
  sessionsKq: PromiseSettledResult<StaffCohortSession[]>,
  cau: { phamVi: string; vai: string; congVai?: string },
): void {
  const loi = (kq: PromiseSettledResult<unknown>): unknown =>
    kq.status === "rejected" ? kq.reason : null;
  const la = (e: unknown, kind: ApiError["kind"]): boolean =>
    e instanceof ApiError && e.kind === kind;

  // MỤC 1 — 401 thắng MỌI nhánh khác. Xét cả ba lời gọi: hết phiên thì phải đi
  // đăng nhập lại, bất kể lời gọi nào phát hiện ra trước.
  for (const kq of [meKq, cohortsKq, sessionsKq]) {
    const e = loi(kq);
    if (la(e, "unauthorized")) throw e;
  }

  // MỤC 5 (xét ở đây vì nó chặn TRƯỚC cổng vai) — `/v1/me` hỏng ở nhánh CÓ cổng
  // vai ⇒ **màn lỗi §6.3 có [Thử lại]**, KHÔNG suy ra 403, KHÔNG render màn quản
  // trị.
  //
  // ⚠️ Phải tường minh vì `roles` mặc định `[]` làm nhánh này hỏng âm thầm theo
  // HAI chiều ngược nhau: coi `[]` là "không có vai" ⇒ ra 403 BÁO SAI LÝ DO
  // (người dùng là admin thật, chỉ là mạng hỏng, và họ đi khiếu nại nhầm chuyện);
  // còn nuốt lỗi rồi vẫn render thì hiện nút mở buổi cho người CHƯA XÁC MINH ĐƯỢC
  // VAI. Màn lỗi tránh cả hai và vẫn không render nút. S-30.
  if (cau.congVai !== undefined && meKq.status === "rejected") throw meKq.reason;

  // MỤC 0 — CỔNG VAI, chạy TRƯỚC bảng R-16/R-39 bên dưới. Không có vai quản trị
  // ⇒ 403, DỪNG, không cần đọc R-16/R-39 nói gì.
  if (cau.congVai !== undefined) {
    const me = meKq.status === "fulfilled" ? meKq.value : null;
    if (me === null || !laQuanTri(me.roles)) throw new ApiError(403, "forbidden", cau.congVai);
  }

  // MỤC 2 — R-39 trả 403 ⇒ màn 403, BẤT KỂ R-16 nói gì. R-39 là cái mang phép
  // kiểm phạm vi thật (`CohortResourceGuard`); R-16 chỉ là nguồn metadata.
  // Cả hai nhánh 403 đều ra MÀN 403 (mục 2). Thứ tự dưới đây chỉ quyết định CÂU
  // CHỮ — và nó phải là R-16 TRƯỚC, không phải R-39 trước.
  //
  // ⚠️ VÌ SAO R-16 ĐI TRƯỚC — đọc từ hợp đồng backend, không đoán:
  // `staff.controller.ts` đặt CÙNG MỘT `@Roles("mentor","trainer",
  // "academic_admin","super_admin")` lên cả `GET cohorts` (dòng 54) lẫn
  // `GET cohorts/:id/sessions` (dòng 83), và `RbacGuard` chạy TRƯỚC
  // `CohortResourceGuard`. Suy ra đúng hai tổ hợp 403 có thật:
  //
  //   • thiếu VAI          ⇒ R-16 **403** và R-39 **403** (cả hai cùng chặn ở RbacGuard)
  //   • có vai, thiếu PHÂN CÔNG ⇒ R-16 **200**, R-39 403 (chặn ở CohortResourceGuard)
  //
  // Tổ hợp "R-16 403 + R-39 200" KHÔNG TỒN TẠI. Nên xét R-39 trước sẽ nuốt mất
  // ca thiếu vai — người thiếu vai bị bảo đi hỏi quản trị viên gán lớp, mà gán
  // bao nhiêu lớp cũng không sửa được. R-16 403 là bằng chứng DỨT KHOÁT về vai,
  // bất kể R-39 nói gì ⇒ nó phải được hỏi trước.
  //
  // (Câu chữ do TẦNG MÀN HÌNH chọn; `api.ts` vẫn không mang câu nào — §6.2.)
  if (la(loi(cohortsKq), "forbidden")) throw new ApiError(403, "forbidden", cau.vai);

  // Tới đây R-16 không 403 ⇒ tài khoản CÓ vai staff ⇒ 403 của R-39 chỉ có thể là
  // thiếu phân công ở lớp này.
  if (la(loi(sessionsKq), "forbidden")) throw new ApiError(403, "forbidden", cau.phamVi);

  // MỤC 4 — còn lại: một lời gọi hỏng ⇒ màn lỗi có [Thử lại]. R-39 xét trước vì
  // nó là nguồn nội dung chính; R-16 hỏng mà R-39 chạy vẫn phải là màn lỗi, KHÔNG
  // hiển thị một nửa màn rồi im lặng về nửa còn lại.
  if (sessionsKq.status === "rejected") throw sessionsKq.reason;
  if (cohortsKq.status === "rejected") throw cohortsKq.reason;

  // MỤC 5 — `/v1/me` hỏng (khác 401) KHÔNG ném ở nhánh `/giang-vien`: nó chỉ cấp
  // tên cho header. Cổng vai của `/quan-tri/*` là việc của lát A4.
}
