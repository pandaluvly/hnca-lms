import { MapPin } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import type { CohortSession } from "@/lib/schemas";

export type SessionLocation = NonNullable<CohortSession["location"]>;

/**
 * `map_url` chỉ render thành LINK khi bắt đầu đúng `https://` (DR D16, Control note F-T4) — giá
 * trị khác (`http://`, `javascript:`, chuỗi rỗng, dữ liệu cũ thiếu) ẨN nút, KHÔNG đoán/sửa URL và
 * KHÔNG đưa giá trị nguy hiểm vào `href`. Server đã kiểm việc này (Plan F Task 1, integration
 * `javascript:` ⇒ 400 lúc GHI); đây là lớp phòng thủ THỨ HAI ở phía ĐỌC — im lặng bỏ qua, không
 * báo lỗi (một `map_url` sai hình dạng không phải lỗi của người đang xem buổi học).
 */
function isSafeMapUrl(url: string | null): url is string {
  return url !== null && url.startsWith("https://");
}

/**
 * Hiện địa điểm một buổi offline/hybrid (DR D16, Plan F Task 4) — DÙNG CHUNG cho dòng buổi
 * (`SessionItem`), trang chi tiết buổi (`.../buoi/[sessionId]`), và Dynamic Primary Card ở Home.
 * KHÔNG tự kiểm `is_released`/`hideSchedule` — location của D16 KHÔNG qua cổng release, chỗ gọi
 * chỉ cần kiểm `location !== null` trước khi dựng component này (cùng nguyên tắc
 * `SessionResourceList`/`SessionMediaEmbed`: gate ở chỗ gọi, component nhận dữ liệu đã qua gate).
 *
 * `leadText` mặc định `"Đến lớp"` (Home, dòng buổi — ngữ cảnh "đi đâu"); trang chi tiết buổi truyền
 * `leadText={null}` vì đã có heading "Địa điểm" riêng ngay phía trên — lặp lại chữ là thừa.
 */
export function SessionLocationInfo({
  location,
  leadText = "Đến lớp",
}: {
  readonly location: SessionLocation;
  readonly leadText?: string | null;
}) {
  return (
    <div>
      <p className="flex items-start gap-1.5 kieu-than font-medium">
        <MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span>
          {leadText !== null ? `${leadText}: ` : ""}
          {location.name}
        </span>
      </p>
      {location.address !== null ? (
        <p className="mt-0.5 pl-[22px] kieu-caption text-muted-foreground">{location.address}</p>
      ) : null}
      {/* Gọi guard TRỰC TIẾP trong điều kiện — TypeScript chỉ thu hẹp `string | null` thành `string`
          khi lời gọi `is`-guard nằm ngay trong nhánh rẽ, KHÔNG thu hẹp qua một biến `boolean` lưu
          trước kết quả (`const canOpenMap = isSafeMapUrl(...)` rồi `canOpenMap ? ... : null` vẫn giữ
          `location.map_url` là `string | null` bên trong nhánh). */}
      {isSafeMapUrl(location.map_url) ? (
        <ButtonLink
          href={location.map_url}
          target="_blank"
          rel="noopener noreferrer"
          variant="ghost"
          size="sm"
          className="mt-1 px-0"
        >
          <MapPin aria-hidden="true" />
          Mở bản đồ
        </ButtonLink>
      ) : null}
    </div>
  );
}
