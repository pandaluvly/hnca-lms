import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import { cn } from "@/lib/utils";

/**
 * Bộ hiển thị Markdown an toàn dùng CHUNG (DR `.ai/DR-web-hoc-vien-v1.md` §9 D24/D25) — MỘT
 * component cho: (1) đề bài (`assignment.prompt_markdown`, mọi chỗ trang học viên đang in), (2)
 * chữ đã nộp (`submission_text`) trong lịch sử nộp bài. `feedback_text` của giảng viên KHÔNG đi qua
 * đây (D25) — vẫn hiện chữ thô như trước.
 *
 * Tập con Markdown D24: đoạn văn, xuống dòng, **đậm**, *nghiêng*, danh sách chấm/số, liên kết
 * `http`/`https`/`mailto`. KHÔNG tiêu đề, bảng, ảnh, HTML thô, màu.
 *
 * — Vì sao AN TOÀN mà không cần sanitizer riêng —
 * `react-markdown` (v9 trở lên) không nhận `dangerouslySetInnerHTML` và không có tuỳ chọn bật
 * `allowDangerousHtml`; muốn HTML thô đi qua bắt buộc phải LẮP THÊM `rehype-raw` — không lắp thì
 * mọi HTML thô gõ trong Markdown nguồn (`<script>`, `<img onerror=...>`) bị `mdast-util-to-hast`
 * BỎ HẲN (không sinh phần tử, không cả hiện dạng chữ thô — xem
 * `mdast-util-to-hast/lib/handlers/html.js`: thiếu `allowDangerousHtml` thì trả `undefined`). Bản
 * này KHÔNG lắp `rehype-raw` — cấm tuyệt đối bằng chính việc không import nó, không phải bằng một
 * cấu hình bật/tắt có thể bị nới sau.
 *
 * `allowedElements` là DANH SÁCH CHO PHÉP (không phải danh sách chặn) — thứ gì không có tên ở đây
 * (`h1`–`h6`, `table`, `img`, `blockquote`, `code`, `hr`, ...) đều bị loại, dù cú pháp Markdown
 * chuẩn nào sinh ra nó (`# tiêu đề`, `| a | b |`). `unwrapDisallowed: true` giữ lại CHỮ bên trong
 * thẻ bị loại (D24: "chữ giữ lại"), chỉ bỏ cái thẻ bọc ngoài — vd `# tiêu đề` còn chữ "tiêu đề",
 * không sinh `<h1>`.
 *
 * `remark-breaks` — D24 "xuống dòng đơn = xuống dòng khi hiển thị", khác Markdown chuẩn (chuẩn gộp
 * xuống dòng đơn thành dấu cách, cần HAI dấu cách cuối dòng hoặc dòng trống mới ngắt đoạn). Bài cũ,
 * bài từ bot/Zalo và đề bài hiện có đều gõ xuống dòng đơn — thiếu plugin này thì hiển thị sai hẳn
 * cách người gõ đã gõ.
 *
 * `urlTransform` mặc định của `react-markdown` (`defaultUrlTransform`) cho qua CẢ `irc(s):`,
 * `xmpp:` và URL tương đối — RỘNG hơn tập D25 cho phép (chỉ `http`/`https`/`mailto`). Hàm
 * `safeUrlTransform` dưới đây THAY THẾ nó bằng đúng ba giao thức, không dùng bản mặc định.
 */

const ALLOWED_ELEMENTS = ["p", "br", "strong", "em", "ul", "ol", "li", "a"];

/** D25 — chỉ `http:`/`https:`/`mailto:`; mọi giao thức khác (`javascript:`, `data:`, tương đối, …)
 * bị chặn về chuỗi rỗng, KHÔNG rơi về bản mặc định của `react-markdown` (rộng hơn tập cho phép). */
const SAFE_URL_PROTOCOL = /^(?:https?|mailto):/i;

function safeUrlTransform(url: string): string {
  return SAFE_URL_PROTOCOL.test(url) ? url : "";
}

/** Liên kết mở tab mới, `rel` đúng D25 — không để trang đích đọc được `document.referrer`/`window.opener`. */
const components: Components = {
  a: ({ node: _node, children, ...props }) => (
    <a {...props} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
};

export function FormattedText({ text, className }: { readonly text: string; readonly className?: string }) {
  return (
    <div
      className={cn(
        "kieu-than [&_ol]:list-decimal [&_ol]:pl-5 [&_p+p]:mt-2 [&_ul]:list-disc [&_ul]:pl-5",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkBreaks]}
        allowedElements={ALLOWED_ELEMENTS}
        unwrapDisallowed
        urlTransform={safeUrlTransform}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
