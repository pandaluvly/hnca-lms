import type { StaffCohort } from "./schemas";
import { cohortStatusBadge } from "./status";

/** Nhóm trạng thái theo thứ tự hiện: lớp đang chạy trước, lớp đã xong và lưu trữ sau. */
const THU_TU_TRANG_THAI: Readonly<Record<string, number>> = {
  in_progress: 0,
  upcoming: 1,
  enrollment_open: 2,
  draft: 3,
  completed: 5,
  archived: 6,
};

/** Trạng thái lạ đứng sau `draft` và trước `completed`: vẫn nổi lên, không chìm xuống cuối. */
const THU_TU_TRANG_THAI_LA = 4;

function hang(status: string): number {
  return THU_TU_TRANG_THAI[status] ?? THU_TU_TRANG_THAI_LA;
}

/**
 * Sắp lớp ở màn staff theo nhóm trạng thái; trong nhóm giữ nguyên thứ tự đầu vào (API trả theo id).
 * Trả về cả hai nhóm riêng: lớp `archived` hiện dưới tiêu đề "Đã lưu trữ".
 */
export function sapLopStaff(cohorts: readonly StaffCohort[]): { dangDung: StaffCohort[]; luuTru: StaffCohort[] } {
  const sorted = cohorts
    .map((c, index) => ({ c, index }))
    .sort((a, b) => hang(a.c.status) - hang(b.c.status) || a.index - b.index)
    .map(({ c }) => c);
  return {
    dangDung: sorted.filter((c) => c.status !== "archived"),
    luuTru: sorted.filter((c) => c.status === "archived"),
  };
}

/**
 * Phụ đề của Thẻ đầu trang danh sách lớp: "2 lớp đang mở đăng ký · 1 lớp đang học". Đếm theo trạng thái trên danh sách
 * đang có, theo thứ tự nhóm của `sapLopStaff`; lớp lưu trữ không tính vì nằm ở dòng riêng cuối danh sách. Không có lớp
 * nào đang dùng ⇒ `undefined` (Thẻ đầu trang bỏ phụ đề).
 */
export function demLopTheoTrangThai(cohorts: readonly StaffCohort[]): string | undefined {
  const dem = new Map<string, number>();
  for (const c of sapLopStaff(cohorts).dangDung) {
    const nhan = cohortStatusBadge(c.status).label.toLowerCase();
    dem.set(nhan, (dem.get(nhan) ?? 0) + 1);
  }
  if (dem.size === 0) return undefined;
  return [...dem].map(([nhan, so]) => `${so} lớp ${nhan}`).join(" · ");
}
