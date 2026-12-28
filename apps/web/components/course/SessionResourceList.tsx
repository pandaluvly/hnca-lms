import { ExternalLink, FileText, Presentation } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import type { SessionResource } from "@/lib/schemas";

/**
 * Học liệu của buổi (R-15 shape, Task 2 Direction) — link tải (`download_url`, presigned R2, TTL
 * ngắn theo `INV-010`) hoặc link ngoài (`external_url`). Chỉ được gọi khi buổi ĐÃ release — server
 * trả `resources: []` khi chưa (gate ở SQL), nên trang cha không cần lọc lại.
 */
export function SessionResourceList({ resources }: { resources: readonly SessionResource[] }) {
  if (resources.length === 0) {
    return <p className="kieu-body-admin text-muted-foreground">Buổi này chưa có học liệu.</p>;
  }

  return (
    <ul className="list-none space-y-2 p-0">
      {resources.map((r) => {
        // R-15: có ĐÚNG một trong hai (`SPEC-web §8b.4`) — `download_url` (file riêng, presigned)
        // hoặc `external_url` (`resource_type: "external_link"`). Không giả định cái nào có trước.
        const href = r.download_url ?? r.external_url ?? null;
        // `slide_pdf` được server ký `inline` ⇒ mở xem ngay trong tab mới (kể cả điện thoại).
        const isSlide = r.resource_type === "slide_pdf" && r.download_url !== undefined;
        return (
          <li
            key={r.id}
            className="flex items-center justify-between gap-3 rounded-[var(--radius)] border p-3"
          >
            <span className="line-clamp-2 min-w-0 break-words kieu-than">{r.title}</span>
            {href !== null ? (
              <ButtonLink
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                variant="ghost"
                size="sm"
                className="shrink-0 px-0"
              >
                {isSlide ? (
                  <Presentation aria-hidden="true" />
                ) : r.download_url !== undefined ? (
                  <FileText aria-hidden="true" />
                ) : (
                  <ExternalLink aria-hidden="true" />
                )}
                {isSlide ? "Xem slide" : r.download_url !== undefined ? "Tải xuống" : "Mở liên kết"}
              </ButtonLink>
            ) : (
              // Ca dữ liệu bất thường (CHECK constraint của `lesson_resources` đòi ít nhất một
              // trong hai) — CẤM render `<a href={null}>` (cùng luật `StaffSessionItem` S-20), nói
              // ra thay vì để nút bấm được nhưng không đi đâu.
              <span className="shrink-0 kieu-caption text-muted-foreground">Chưa có liên kết</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
