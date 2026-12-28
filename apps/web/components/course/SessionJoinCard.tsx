import { Lock } from "lucide-react";
import { SessionLocationInfo, type SessionLocation } from "@/components/course/SessionLocation";
import { ZoomJoinActions } from "@/components/course/ZoomJoinActions";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { providerSuffix } from "@/lib/format";

/**
 * Thẻ "Vào lớp" của trang buổi (`SPEC-giao-dien-phase1 §5.2` mục 2).
 *
 * Buổi chưa qua ⇒ Card Nổi bật (đây là việc tiếp theo của học viên); buổi đã qua hoặc đã huỷ ⇒ Card Thường, không nút.
 * Luật nút giống `DynamicPrimaryCard` (`SPEC-web-ui §4.2.2`): có link và buổi đã mở ⇒ `ButtonLink`; còn lại ⇒
 * `<button disabled>` kèm câu giải thích, không dựng `<a href>` từ link rỗng. Câu giải thích khi đã mở mà thiếu link
 * giống dòng buổi (`SessionItem`).
 *
 * Địa điểm không qua cổng release (D16): hiện ở thẻ này cả khi buổi đã qua. Buổi chỉ học tại chỗ không có nút vào phòng.
 * Nút vào phòng chọn theo thiết bị (`ZoomJoinActions`): web / app Zoom / hướng dẫn riêng cho trình duyệt trong Zalo.
 */
export function SessionJoinCard({
  sessionId,
  isReleased,
  meetingUrl,
  meetingProvider,
  meetingPasscode,
  location,
  ended,
  online,
  leadMinutes,
}: {
  readonly sessionId: number;
  readonly isReleased: boolean;
  readonly meetingUrl: string | null;
  readonly meetingProvider: string | null;
  readonly meetingPasscode: string | null;
  readonly location: SessionLocation | null;
  /** Buổi đã qua hoặc đã huỷ: thẻ Thường, không nút. */
  readonly ended: boolean;
  /** Buổi có phần trực tuyến (không phải lớp tự học, không phải buổi chỉ học tại chỗ). */
  readonly online: boolean;
  readonly leadMinutes: number;
}) {
  const title = online ? (location !== null ? "Học trực tuyến và tại lớp" : "Học trực tuyến") : "Học tại lớp";
  const canJoin = isReleased && meetingUrl !== null;
  return (
    <Card as="section" variant={ended ? "thuong" : "noi-bat"} aria-labelledby="buoi-vao-lop">
      <CardBody>
        <CardHeader id="buoi-vao-lop" eyebrow="Vào lớp" title={title} className="mb-0" />
        {online && !ended ? (
          canJoin ? (
            <div className="mt-3">
              <ZoomJoinActions
                sessionId={sessionId}
                meetingUrl={meetingUrl}
                meetingProvider={meetingProvider}
                appLabel={`Vào lớp học${providerSuffix(meetingProvider)}`}
                size="lg"
                className="sm:w-auto"
              />
              {meetingPasscode !== null ? (
                <p className="kieu-body-admin mt-2 text-muted-foreground">
                  Mật khẩu: <span className="tabular-nums font-medium">{meetingPasscode}</span>
                </p>
              ) : null}
            </div>
          ) : (
            <div className="mt-3">
              {/* `aria-disabled`: nút vẫn nhận focus để trình đọc màn hình đọc được lý do ngay dưới; bấm không làm gì. */}
              <Button size="lg" aria-disabled="true" aria-describedby={`vao-lop-ly-do-${sessionId}`} className="sm:w-auto">
                <Lock aria-hidden="true" />
                Vào lớp học
              </Button>
              <p id={`vao-lop-ly-do-${sessionId}`} className="kieu-body-admin mt-2 text-muted-foreground">
                {isReleased
                  ? "Buổi này chưa có link phòng học."
                  : `Link vào lớp sẽ hiện ở trang Tổng quan và Lịch học khi lớp mở, khoảng ${leadMinutes} phút trước giờ học.`}
              </p>
            </div>
          )
        ) : null}
        {location !== null ? (
          <div className="mt-3">
            <SessionLocationInfo location={location} leadText={null} />
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
