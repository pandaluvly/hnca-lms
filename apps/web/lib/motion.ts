import { MOTION_DURATION_BASE_MS } from "./tokens.generated";

/**
 * Thời lượng chuyển động dùng trong JS: lấy từ `--motion-duration-base` của token thư viện
 * (`lib/tokens.generated.ts`, sinh cùng `app/tokens.generated.css`). Timer gỡ phần tử sau animation
 * thoát phải đợi đúng bằng CSS; `lib/motion.spec.ts` đối chiếu với file CSS sinh.
 */
export const MOTION_BASE_MS = MOTION_DURATION_BASE_MS;
