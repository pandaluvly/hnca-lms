import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { MUC_GHI_HINH_ID } from "@/lib/chinh-sach";
import { EMAIL_LIEN_HE } from "@/lib/lien-he";

const LinkEmail = () => (
  <a href={`mailto:${EMAIL_LIEN_HE}`} className="font-medium text-primary underline underline-offset-2">
    {EMAIL_LIEN_HE}
  </a>
);

/**
 * Nội dung trang `/chinh-sach-quyen-rieng-tu` (công khai, không cần đăng nhập khi đã công bố).
 *
 * Mỗi câu ở đây phải đúng với code đang chạy: dữ liệu nào thu, gửi đi đâu, giữ bao lâu. Đổi hành
 * vi dữ liệu (thêm trường, thêm nhà cung cấp, thêm/bỏ tiến trình xoá) thì sửa trang này cùng lúc.
 * Chỉ khẳng định điều HNCA kiểm soát; với bên thứ ba (nhà cung cấp AI, Zalo) chỉ nói HNCA gửi gì,
 * việc họ xử lý theo điều khoản của họ — không hứa thay họ.
 */
export function NoiDungChinhSach() {
  return (
    <main className="mx-auto w-full max-w-[var(--size-content-text)] px-4 pb-16 pt-6 sm:px-6">
      <Link href="/" className="inline-flex min-h-11 items-center" aria-label="Trang chủ">
        <Logo />
      </Link>
      <div className="kieu-than mt-4 flex flex-col gap-5 leading-relaxed">
        <PageHeader title="Chính sách quyền riêng tư" subtitle="Cập nhật lần cuối: 21/10/2026" />

        <Card>
          <CardBody className="space-y-3">
            <p>
              Trang này nói rõ hệ thống học tập của Hưng Nghiệp Cùng AI (HNCA) thu những dữ liệu nào của anh/chị, dùng để
              làm gì, gửi tới đâu và giữ bao lâu. Đơn vị chịu trách nhiệm về dữ liệu: HKD Otanic.
            </p>
            <p>
              Trang chỉ cam kết những gì HNCA tự làm. Nội dung HNCA gửi tới dịch vụ bên ngoài (nhà cung cấp AI, Zalo) được
              dịch vụ đó xử lý theo điều khoản của họ; HNCA không quyết định việc họ lưu giữ.
            </p>
          </CardBody>
        </Card>

        <SectionCard title="Tài khoản và hồ sơ">
          <ul className="list-disc space-y-1 pl-5">
            <li>Anh/chị đăng nhập bằng tài khoản Google. HNCA nhận email, tên hiển thị và ảnh đại diện Google cung cấp; HNCA không nhận mật khẩu Google của anh/chị.</li>
            <li>Mỗi phiên đăng nhập được lưu kèm địa chỉ IP và thông tin trình duyệt.</li>
            <li>Khi đăng ký khoá học, HNCA lưu họ tên, email và số điện thoại anh/chị cung cấp. Trong hồ sơ, anh/chị có thể tự điền số điện thoại và cách xưng hô.</li>
            <li>Với một số thao tác làm thay đổi dữ liệu (ví dụ chấm bài, đổi thông tin buổi học), HNCA ghi lại ai làm, làm gì, lúc nào, có thể kèm địa chỉ IP và thông tin trình duyệt.</li>
          </ul>
        </SectionCard>

        <SectionCard title="Bài nộp và tệp">
          <ul className="list-disc space-y-1 pl-5">
            <li>HNCA lưu phần chữ, đường link và tệp anh/chị nộp cho từng bài tập. Tệp được lưu trên dịch vụ lưu trữ Cloudflare R2.</li>
            <li>Giảng viên và mentor được phân công lớp của anh/chị, cùng quản trị học vụ, xem được bài nộp, nhận xét và điểm.</li>
            <li>Bài nộp và tệp đính kèm có thể được công cụ AI đọc để hỗ trợ giảng viên xem bài. AI không chấm điểm; giảng viên quyết định kết quả.</li>
          </ul>
        </SectionCard>

        <SectionCard title="Điểm danh">
          <p>Khi anh/chị check-in bằng mã của buổi học, HNCA ghi anh/chị có mặt ở buổi nào và lúc nào. Lúc check-in, HNCA không lấy vị trí của anh/chị.</p>
        </SectionCard>

        <div id={MUC_GHI_HINH_ID} className="scroll-mt-6">
          <SectionCard title="Ghi hình buổi học và phụ đề">
            <ul className="list-disc space-y-1 pl-5">
              <li>Buổi học trực tuyến qua Zoom được ghi hình. Bản ghi có hình và tiếng của buổi học, gồm cả hình, tiếng và tên hiển thị của anh/chị khi anh/chị bật camera, micro hoặc phát biểu.</li>
              <li>Zoom ghi cả khung chat của buổi học. Zoom cũng có thể tách riêng tiếng của từng người tham gia, khung người đang nói và khung màn hình chia sẻ, và tạo dòng thời gian ai nói lúc nào cùng bản tóm tắt buổi học.</li>
              <li>Bản ghi nằm trên Zoom và được Zoom tự xoá theo hạn của tài khoản Zoom (hiện khoảng 40 ngày). HNCA chép bản ghi cùng các phần trên sang dịch vụ lưu trữ Cloudflare R2.</li>
              <li>Học viên ghi danh lớp đó, giảng viên và mentor được phân công lớp, cùng quản trị học vụ, xem được bản ghi và phụ đề của buổi. Tiếng riêng của từng người, khung chat, dòng thời gian và bản tóm tắt chỉ giảng viên được phân công lớp và quản trị học vụ được truy cập; học viên thì không.</li>
              <li>HNCA có thể cắt phần giảng của giảng viên trong bản ghi để đăng lên mạng. Đoạn nào có hình, tiếng hoặc tên của anh/chị thì HNCA hỏi anh/chị trước khi đăng.</li>
              <li>Để làm phụ đề, HNCA chuyển tiếng trong bản ghi thành chữ. Một phần chạy trên máy chủ của HNCA; một phần tiếng được gửi tới nhà cung cấp AI bên ngoài (OpenAI hoặc Google). Sau đó HNCA có thể gửi chữ của phụ đề (không gửi tiếng) tới một nhà cung cấp AI bên ngoài, Google, OpenAI hoặc Anthropic, để sửa lỗi chính tả và dấu câu. Nội dung đó được nhà cung cấp xử lý theo điều khoản của nhà cung cấp đó.</li>
              <li>Các tệp âm thanh HNCA tự tách ra để chuyển chữ được xoá ngay khi có phụ đề. Phụ đề được lưu cùng bản ghi trên Cloudflare R2.</li>
              <li>Nếu không muốn hình hoặc tiếng của mình có trong bản ghi, anh/chị có thể tắt camera và micro trong lúc học.</li>
            </ul>
          </SectionCard>
        </div>

        <SectionCard title="Trợ lý Bé Thông">
          <ul className="list-disc space-y-1 pl-5">
            <li>HNCA lưu câu hỏi, câu trả lời và ảnh hoặc tệp anh/chị gửi kèm để Bé Thông nhớ cuộc trò chuyện. Anh/chị và quản trị học vụ xem được lịch sử này; học viên khác thì không.</li>
            <li>Để trả lời, HNCA gửi nội dung câu hỏi, tệp gửi kèm và tên gọi của anh/chị tới nhà cung cấp mô hình AI bên ngoài: Google, và Anthropic khi cần dự phòng. Nội dung đó được nhà cung cấp xử lý theo điều khoản của nhà cung cấp đó.</li>
            <li>HNCA tự xoá lịch sử trò chuyện với Bé Thông khi cuộc trò chuyện không có lượt mới trong 12 tháng, và tự xoá ảnh hoặc tệp gửi kèm sau 90 ngày kể từ ngày gửi.</li>
            <li>Tin nhắn anh/chị gửi Bé Thông qua Zalo cũng được HNCA lưu như trên. Tin nhắn đi qua Zalo nên Zalo xử lý chúng theo điều khoản của Zalo; tin nhắn trong nhóm Zalo thì thành viên nhóm đều thấy.</li>
            <li>HNCA đếm số câu anh/chị hỏi mỗi ngày để giới hạn lượt dùng; bảng đếm không chứa nội dung câu hỏi.</li>
          </ul>
        </SectionCard>

        <SectionCard title="AI đọc giúp giảng viên">
          <p>
            Giảng viên có thể bấm &quot;AI đọc giúp&quot; để AI tóm tắt bài nộp và đối chiếu với đề. HNCA chỉ gửi cho AI đề bài, phần
            chữ và tệp của bài nộp, kèm lần nộp thứ mấy, bài có nộp muộn không và bài có kèm link ngoài không (HNCA không mở
            link đó); HNCA không gửi kèm họ tên, email, số điện thoại hay tên lớp của anh/chị (nếu chính bài nộp có những
            thông tin này thì chúng đi theo bài). HNCA không lưu bản AI đọc. Nội dung gửi đi được nhà cung cấp AI (Google, và
            Anthropic khi cần dự phòng) xử lý theo điều khoản của nhà cung cấp đó. AI không chấm điểm; giảng viên quyết định kết quả.
          </p>
        </SectionCard>

        <SectionCard title="Thời gian lưu và quyền của anh/chị">
          <ul className="list-disc space-y-1 pl-5">
            <li>Ngoài lịch sử và tệp gửi kèm của Bé Thông, bản ghi trên Zoom và tệp âm thanh tách ra để chuyển chữ nói ở trên, HNCA hiện chưa đặt mốc tự xoá cho tài khoản, hồ sơ, bài nộp, điểm danh, bản ghi buổi học (gồm tiếng riêng của từng người và khung chat) và phụ đề lưu trên Cloudflare R2.</li>
            <li>Nhật ký thao tác được giữ để đối soát; hệ thống không cho sửa hay xoá nhật ký này.</li>
            <li>Anh/chị có thể gửi yêu cầu xem, sửa hoặc xoá dữ liệu HNCA đang lưu về anh/chị bằng cách nhắn đội ngũ giảng viên HNCA hoặc gửi email tới <LinkEmail />. HNCA không xoá thay được nội dung đã gửi tới nhà cung cấp AI hoặc Zalo.</li>
            <li>Vui lòng không gửi thông tin nhạy cảm như số tài khoản, mật khẩu hay giấy tờ tuỳ thân qua bài nộp hoặc Bé Thông.</li>
          </ul>
        </SectionCard>

        <SectionCard title="Liên hệ">
          <p>Mọi câu hỏi hay yêu cầu về quyền riêng tư, vui lòng gửi email tới <LinkEmail />.</p>
        </SectionCard>
      </div>
    </main>
  );
}
