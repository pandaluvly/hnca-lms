import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { SessionLocationInfo } from "@/components/course/SessionLocation";
import { ZoomJoinActions } from "@/components/course/ZoomJoinActions";
import { formatSessionWhen, formatShortDate, formatTime, providerSuffix } from "@/lib/format";
import { sessionBadgeAt, type StatusBadge } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { CohortSession } from "@/lib/schemas";

/**
 * Một dòng buổi học trong danh sách (`SPEC-web-ui §4.4`, Task 2: bấm được vào trang chi tiết).
 *
 * ⚠️ Bản đầu chỉ hiện tên bài + giờ bắt đầu + huy hiệu, và **thiếu bốn thứ mà
 * wireframe của spec có** (review độc lập bắt): giờ KẾT THÚC, hạn nộp bài, câu
 * giải thích khi buổi chưa mở, và lối vào phòng học khi buổi đã mở.
 *
 * Thiếu chúng không làm trang đỏ — nó chỉ làm màn "Lịch học" trở nên vô dụng
 * đúng lúc học viên cần nhất: sát giờ học, mở lịch ra mà không có đường vào lớp.
 *
 * Tên bài đã được SERVER rút gọn thành "Buổi N" khi chưa mở — client KHÔNG tự
 * rút gọn lại, và cũng không có gì để rút gọn.
 *
 * `cohortId` mới ở Task 2 (D2): dòng buổi bấm được vào `/lop-cua-toi/{cohortId}/buoi/{session.id}` —
 * MỌI buổi, kể cả chưa release (trang chi tiết đã tự lo nhánh "chưa release", DESIGN-TOKENS §5 (Hover) nên hover LUÔN
 * bật, không có ca nào ở đây là "chỉ hiển thị"). Chỉ phần TIÊU ĐỀ/GIỜ/HUY HIỆU nằm trong `<Link>` —
 * nút "Vào phòng học" bên dưới giữ NGUYÊN là `<a>` riêng, lồng một `<a>` trong `<a>` là HTML không
 * hợp lệ (trình duyệt tự "làm phẳng", điều hướng sai đích khi bấm nhầm khu vực).
 *
 * `hideSchedule` mới ở D15 (Plan C task 6, mặc định `false`) — lớp `self_paced`: mọi buổi mở CÙNG
 * lúc, không giờ học/phòng họp cố định (migration `016`, mọi buổi CHUNG một `session_date` = ngày
 * kích hoạt lớp) — hiện giờ/nút "Vào phòng học" ở đây là thông tin BỊA, không phải thông tin thật
 * bị trễ. Ẩn CẢ HAI khối đó khi `true`; tiêu đề bài vẫn giữ nguyên. Huy hiệu trạng thái CŨNG ẩn khi
 * `true` — xem mục 2 bên dưới.
 *
 * `session.location` (D16, Plan F Task 4) — hiện NGAY sau khối `<Link>`, ĐỘC LẬP với
 * `hideSchedule`/`is_released`: địa điểm KHÔNG qua cổng release (khác `meeting_url` ngay dưới đây)
 * và không phải "giờ học/phòng họp cố định" mà `hideSchedule` đang ẩn — người phải đi lại cần biết
 * địa điểm dù buổi chưa mở hay lớp có đang self_paced hay không (trên thực tế self_paced không có
 * location, nhưng component này không giả định điều đó thay server).
 *
 * Hai luật dòng buổi (`docs/spec/SPEC-web-ui.md §4.2.6`):
 *
 * 1. **Vùng chạm dòng buổi ≥ 44px** — mọi hàng có `min-h-11` (DESIGN-TOKENS §5, "Mọi vùng chạm ≥
 *    44×44px"). Khi `hideSchedule` hàng chỉ còn một dòng tiêu đề nên thêm `items-center` để căn giữa.
 * 2. **Huy hiệu trạng thái sai nghĩa** — mọi buổi self_paced tạo bởi `db/create-self-paced-cohort.mjs`
 *    giữ NGUYÊN `status='scheduled'` mặc định (D15: mở hết cùng lúc, không có buổi "đang/sắp diễn
 *    ra"), nên `sessionBadge` sẽ trả "Sắp diễn ra" cho MỌI dòng dù bài đã mở — nói dối. Quyết định
 *    (ghi ở `docs/spec/SPEC-web-ui.md §4.2.6`): ẨN HẲN huy hiệu khi `hideSchedule`, không thay bằng nhãn
 *    trung tính — self_paced không có trạng thái buổi nào đáng nói (không "đang diễn ra", không "đã
 *    huỷ"); tiến độ bài thật đã hiện ở `NextLessonCard`/hạn nộp bài ngay dưới, thêm một nhãn tĩnh ở
 *    đây là trùng lặp không mang thông tin mới.
 */
export function SessionItem({
  session,
  timeZone,
  cohortId,
  hideSchedule = false,
  finished = false,
  now,
  badge: badgeOverride,
  className,
}: {
  session: CohortSession;
  timeZone: string;
  cohortId: number;
  hideSchedule?: boolean;
  /** Buổi đã kết thúc (nhóm "Đã học"): không còn lối vào phòng học/mật khẩu để hiện. */
  finished?: boolean;
  /** Đồng hồ của màn, để biết khi nào thêm năm vào ngày. Không truyền ⇒ đọc đồng hồ lúc vẽ. */
  now?: Date;
  /** Thay chip trạng thái của buổi (vd "Buổi tiếp theo" ở lịch desktop). */
  badge?: StatusBadge;
  className?: string;
}) {
  // self_paced (`hideSchedule`): không hiện huy hiệu (docstring mục 2).
  const badge = hideSchedule
    ? null
    : badgeOverride ??
      sessionBadgeAt(
        { status: session.status, isReleased: session.is_released, startTime: session.session_date, endTime: session.end_time },
        now ?? new Date(),
      );
  const canJoin = session.is_released && session.meeting_url !== null;

  return (
    <li className={cn("py-1", className)}>
      <Link
        href={`/lop-cua-toi/${cohortId}/buoi/${session.id}`}
        // DESIGN-TOKENS §5: hàng BẤM ĐƯỢC → nền `--primary-fill` + `elevation-1` khi hover, chuyển
        // động theo `--motion-duration-fast`. Âm `mx`/`px` để vùng hover tràn ra hết bề ngang `<li>` mà
        // không đổi vị trí chữ bên trong. `items-center` chỉ khi `hideSchedule` — docstring trên.
        className={cn(
          "-mx-2 flex min-h-11 items-start justify-between gap-3 rounded-[var(--radius)] px-2 py-1.5 transition-[background-color,box-shadow,scale] duration-[var(--motion-duration-fast)] ease-standard active:scale-[0.98] hover:bg-primary-fill hover:shadow-elevation-1",
          hideSchedule && "items-center",
        )}
      >
        <div className="min-w-0">
          <p className="kieu-than-strong line-clamp-2 break-words">{session.lesson.title}</p>
          {!hideSchedule ? (
            <p className="kieu-caption mt-0.5 tabular-nums text-text-tertiary">
              {formatSessionWhen(session.session_date, session.end_time, timeZone, now ?? new Date())}
            </p>
          ) : null}
          {session.assignment_deadline !== null ? (
            // `assignment_deadline` được R-03 trả về CẢ KHI buổi chưa mở — đó là
            // thông tin lịch, học viên cần để sắp xếp thời gian (docstring của
            // `me.controller.ts` ghi rõ). Không hiện là giấu mất một cái hạn.
            <p className="kieu-caption mt-0.5 tabular-nums text-warning-ink">
              Hạn nộp bài: {formatTime(session.assignment_deadline, timeZone)} ·{" "}
              {formatShortDate(session.assignment_deadline, timeZone)}
            </p>
          ) : null}
        </div>
        {/* Chevron cuối hàng: dấu hiệu hàng bấm được, không chỉ dựa vào nền khi hover. */}
        <span className="flex shrink-0 items-center gap-1 self-center">
          {badge !== null ? <Badge badge={badge} className="shrink-0" /> : null}
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </span>
      </Link>

      {session.location !== null ? (
        <div className="mt-2">
          {/* Buổi đã qua: địa điểm chỉ để tra lại, không còn là lời nhắc "Đến lớp". */}
          <SessionLocationInfo location={session.location} leadText={finished ? null : "Đến lớp"} />
        </div>
      ) : null}

      {hideSchedule || finished ? null : !session.is_released ? (
        <p className="kieu-caption mt-2 text-muted-foreground">
          Nội dung buổi học sẽ hiện khi lớp mở buổi này.
        </p>
      ) : canJoin ? (
        <div className="mt-2">
          <ZoomJoinActions
            sessionId={session.id}
            meetingUrl={session.meeting_url ?? ""}
            meetingProvider={session.meeting_provider}
            appLabel={`Vào phòng học${providerSuffix(session.meeting_provider)}`}
            appVariant="ghost"
            size="sm"
          />
          {session.meeting_passcode !== null ? (
            <p className="kieu-caption mt-1 text-muted-foreground">
              Mật khẩu: <span className="tabular-nums font-medium">{session.meeting_passcode}</span>
            </p>
          ) : null}
        </div>
      ) : (
        // Đã mở nhưng KHÔNG có link (buổi học trực tiếp, hoặc lớp quên dán link).
        // Vẫn phải nói ra — im lặng thì học viên tưởng mình bỏ sót gì đó.
        <p className="kieu-caption mt-2 text-muted-foreground">Buổi này chưa có link phòng học.</p>
      )}
    </li>
  );
}
