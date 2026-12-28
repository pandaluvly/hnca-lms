import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Bố cục desktop của trang chủ: có cột Bé Thông bên phải, hoặc không (hai hàng, không để trống cột). */
export type HomeLayout = "co-be-thong" | "khong-be-thong";

/**
 * Lưới trang chủ (học viên `/lop-cua-toi/[id]`, giảng viên `/giang-vien`).
 *
 * Dưới `lg`: một cột `minmax(0, 1fr)` — dòng dài bị cắt trong ô thay vì đẩy cột rộng hơn trang — ô xếp
 * theo thứ tự DOM. Từ `lg`, hai cột:
 * - `co-be-thong` (mặc định): ô nội dung (`HOME_MAIN_CELL`) xếp chồng ở cột trái, Bé Thông
 *   (`HomeAssistantCell`) chiếm cột phải suốt ba hàng. Lưới không kéo giãn ô (`lg:items-start`) nên thẻ trái
 *   cao theo nội dung; riêng ô Bé Thông kéo giãn (`lg:self-stretch`) cho bằng tổng cột trái, khung bên trong
 *   đặt tuyệt đối để cuộc trò chuyện dài không đẩy các hàng cao lên.
 * - `khong-be-thong`: hàng 1 = thẻ việc tiếp theo ‖ lịch (`HOME_ROW1_LEFT`, `HOME_ROW1_RIGHT`, kéo giãn bằng
 *   nhau), hàng 2 = việc cần làm trải hết bề ngang (`HOME_ROW2_FULL`).
 */
export function HomeGrid({ className, layout = "co-be-thong", ...props }: HTMLAttributes<HTMLDivElement> & { layout?: HomeLayout }) {
  return (
    <div
      data-layout={layout}
      className={cn(
        "grid grid-cols-1 gap-5 lg:grid-cols-2",
        layout === "co-be-thong" ? "lg:grid-rows-[auto_auto_1fr] lg:items-start" : "lg:grid-rows-[auto_auto] lg:items-stretch",
        className,
      )}
      {...props}
    />
  );
}

/** Class của một ô nội dung trong `HomeGrid` — luôn ở cột trái từ `lg`. */
export const HOME_MAIN_CELL = "lg:col-start-1";

/** Hai ô hàng 1 của bố cục `khong-be-thong`; thẻ con kéo cao bằng ô (`lg:*:h-full`). */
export const HOME_ROW1_LEFT = "lg:col-start-1 lg:row-start-1 lg:*:h-full";
export const HOME_ROW1_RIGHT = "lg:col-start-2 lg:row-start-1 lg:*:h-full";
/** Ô hàng 2 của bố cục `khong-be-thong`, trải hai cột. */
export const HOME_ROW2_FULL = "lg:col-span-2 lg:col-start-1 lg:row-start-2";

/** Ô Bé Thông của `HomeGrid`. `frameClassName` thêm class cho khung bên trong (vd. trần chiều cao dưới `lg`). */
export function HomeAssistantCell({ children, frameClassName }: { readonly children: ReactNode; readonly frameClassName?: string }) {
  return (
    <div className="lg:relative lg:col-start-2 lg:row-span-3 lg:row-start-1 lg:min-h-[32rem] lg:self-stretch">
      <div className={cn("lg:absolute lg:inset-0", frameClassName)}>{children}</div>
    </div>
  );
}
