"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ApiError, releaseCohortSession } from "@/lib/api";
import type { StaffCohortSession } from "@/lib/schemas";

/**
 * Nút [Mở buổi ngay] — đường DỰ PHÒNG, không phải đường chính.
 *
 * Cron `session_release` mới là đường chính (§2 Q3 hệ quả 1); nút này cho ba ca:
 * `release_policy='manual_open'`, cron hỏng, và buổi lọt cửa sổ grace 24h.
 *
 * ── VÌ SAO BẮT BUỘC CÓ BƯỚC XÁC NHẬN ──
 *
 * **Không tồn tại endpoint đóng lại buổi đã mở** (§1.2). Một cú bấm nhầm là cửa
 * MỘT CHIỀU — và trên màn admin, mọi lớp nằm cạnh nhau. Hộp xác nhận phải nêu
 * ĐÍCH DANH buổi nào của lớp nào (S-07), không phải "bạn có chắc không?".
 *
 * Dùng `Dialog` chung chứ không `window.confirm`: `window.confirm` không nêu được
 * tên buổi cho trình đọc màn hình một cách đáng tin, và không đo được bằng test.
 * Lỗi 403 / 404 / 5xx hiện ngay trong hộp; hai nhánh 200 / 409 đóng hộp và báo lên màn hình.
 */
export function ReleaseSessionButton({
  session,
  cohortLabel,
  reload,
  baoKetQua,
}: {
  session: StaffCohortSession;
  /**
   * Nhãn lớp ĐÃ DỰNG SẴN, do màn hình truyền xuống — KHÔNG dựng lại ở đây.
   *
   * Bản đầu tự dựng `cohort !== null ? ... : \`Lớp #${session.id}\`` và cắm nhầm
   * **id BUỔI** vào chỗ **id LỚP**: đúng nhánh R-16 không thấy lớp mà R-39 vẫn
   * trả buổi (ca S-28), hộp xác nhận nêu sai lớp — trên một cửa MỘT CHIỀU. Công
   * thức nhãn lùi đã có sẵn đúng một chỗ ở `StaffSessionsScreen`; chép nó ra chỗ
   * thứ hai là tự tạo hai sự thật để lệch nhau.
   */
  cohortLabel: string;
  reload: () => void;
  /**
   * Đẩy kết quả LÊN MÀN HÌNH cho hai nhánh làm buổi chuyển sang đã-mở (200 và
   * 409). Nút này KHÔNG được tự giữ hai câu đó.
   *
   * ⚠️ VÌ SAO KHÔNG GIỮ ĐƯỢC — reviewer độc lập bắt (Claude opus, 2026-09-10):
   * `StaffSessionItem` **cố tình** chỉ vẽ `action` khi `!session.is_released`.
   * Nên ngay khi lượt tải lại trả về với `is_released: true`, CHÍNH nút này bị gỡ
   * khỏi cây — và câu thông báo nằm trong state của nó chết theo. Đo trên prod
   * 2026-09-10: câu 409 không hiện một khung hình nào (0/120 mẫu trong 3 giây).
   *
   * Đây là lý do bản sửa đầu (chỉ đổi `useAsync` để giữ dữ liệu cũ lúc tải lại)
   * KHÔNG đủ: nó chỉ giữ câu đó sống trong lúc tải lại, rồi vẫn mất khi tải xong.
   * Chủ sở hữu đúng của câu này là màn hình — thứ không biến mất theo trạng thái
   * của một buổi.
   *
   * Ba nhánh LỖI (403 / 404 / 5xx) thì giữ ở đây, trong hộp xác nhận, có chủ
   * đích: chúng đều để `is_released` NGUYÊN LÀ false nên thẻ buổi còn đó, và câu
   * cảnh báo cửa một chiều vẫn ở trước mắt người bấm (S-08).
   */
  baoKetQua: (kq: { tone: "ok" | "trungTinh"; text: string }) => void;
}) {
  const router = useRouter();
  const [buoc, setBuoc] = useState<"idle" | "xacNhan" | "dangGui">("idle");
  /**
   * CHỈ dành cho ba nhánh lỗi (403 / 404 / 5xx). Hai nhánh 200 và 409 đi qua
   * `baoKetQua` lên màn hình — xem lời giải thích ở prop đó.
   */
  const [ketQua, setKetQua] = useState<
    { tone: "loi"; text: string; thuLai?: boolean } | null
  >(null);

  const tenBuoi = `Buổi ${session.lesson.order_index} — ${session.lesson.title}`;

  async function moBuoi() {
    // Khoá NGAY, trước cả `await`. Cấm bấm lần hai — không phải vì backend sợ
    // (CAS đã idempotent), mà vì hai lời gọi song song làm người bấm không đọc
    // được kết quả nào là thật. S-09.
    if (buoc === "dangGui") return;
    setBuoc("dangGui");
    setKetQua(null);
    try {
      await releaseCohortSession(session.id);
      baoKetQua({ tone: "ok", text: "Đã mở buổi. Học viên thấy link phòng học ngay bây giờ." });
      setBuoc("idle");
      // §5.3 bước 3: KHÔNG tự lật `is_released` ở client — tải lại và để server
      // nói buổi đã mở. Client tự sửa state là dựng một sự thật thứ hai.
      reload();
    } catch (err) {
      setBuoc("idle");
      // §5.2 mục 1 / §6.3 — **401 THẮNG MỌI NHÁNH KHÁC**, kể cả ở lệnh ghi.
      //
      // Phải xét TRƯỚC mọi thứ, và tuyệt đối không rơi xuống nhánh 5xx: nhánh đó
      // mời người ta bấm [Thử lại], mà bấm lại một phiên ĐÃ HẾT HẠN thì lần nào
      // cũng 401 — người dùng bấm mãi trên một cửa đã khoá, trong khi việc đúng
      // là đăng nhập lại. Hai màn `/quan-tri` cũng đưa về `/dang-nhap` đúng cách
      // này khi `useAsync` gặp 401; lệnh ghi không được là ngoại lệ.
      // Reviewer độc lập bắt (vòng 2): bản trước để 401 rơi vào nhánh fallback.
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      if (err instanceof ApiError && err.code === "SESSION_ALREADY_RELEASED") {
        // ⚠️ 409 KHÔNG PHẢI MÀN ĐỎ. Đây là ca THƯỜNG GẶP NHẤT vào đúng đêm quan
        // trọng: admin bấm lúc 19:00:30 trong khi cron vừa mở lúc 19:00:00. Vẽ
        // nó thành lỗi sẽ khiến người đang căng thẳng tin là buổi CHƯA mở và đi
        // làm thêm thứ khác — trong khi trạng thái thật đã đúng ý muốn. S-06.
        baoKetQua({
          tone: "trungTinh",
          text: "Buổi này đã được mở (có thể do lịch tự động vừa chạy).",
        });
        reload();
        return;
      }
      if (err instanceof ApiError && err.kind === "forbidden") {
        // §6.2 — KHÔNG có nút thử lại: cùng tài khoản bấm lại vẫn 403. S-22.
        // Hộp còn mở để câu lỗi nằm trong hộp; nút "Mở buổi" bị khoá.
        setBuoc("xacNhan");
        setKetQua({ tone: "loi", text: "Tài khoản này không có quyền mở buổi." });
        return;
      }
      if (err instanceof ApiError && err.kind === "not_found") {
        // 404 SESSION_NOT_FOUND — lỗi THẬT, phải khác hẳn ca 409 (S-23). KHÔNG
        // có [Thử lại]: buổi không tồn tại thì bấm lại vẫn 404, y như ca 403.
        setBuoc("xacNhan");
        setKetQua({ tone: "loi", text: "Buổi này không còn tồn tại. Hãy tải lại danh sách." });
        return;
      }
      // 5xx và mất mạng — §6.3, CÓ [Thử lại] (S-08). Đây là ca DUY NHẤT bấm lại
      // có nghĩa: lỗi nằm ở phía hệ thống, không phải ở việc người dùng vừa làm.
      //
      // Giữ `buoc = "xacNhan"` để hộp xác nhận KHÔNG đóng: người bấm vẫn đang ở
      // giữa hành động, và câu cảnh báo cửa một chiều vẫn phải ở trước mắt họ.
      // Nút chính của hộp đổi thành [Thử lại].
      setBuoc("xacNhan");
      setKetQua({
        tone: "loi",
        text: "Lỗi từ hệ thống, không phải do anh/chị.",
        thuLai: true,
      });
    }
  }

  const dangGui = buoc === "dangGui";
  // 403 / 404: bấm lại vẫn ra đúng kết quả đó ⇒ khoá nút chính, chỉ còn [Huỷ].
  const hetDuongGui = ketQua !== null && ketQua.thuLai !== true;

  return (
    <div className="flex flex-col items-start gap-1">
      {/* Dùng `Button` primitive, KHÔNG dựng lại `<button>` thô: nút này là CỬA MỘT CHIỀU,
          vùng chạm phải ≥ 44×44px (`DESIGN-TOKENS §5`). */}
      <Button size="sm" onClick={() => { setKetQua(null); setBuoc("xacNhan"); }}>
        Mở buổi ngay
      </Button>

      <Dialog
        open={buoc !== "idle"}
        busy={dangGui}
        onClose={() => { setBuoc("idle"); setKetQua(null); }}
        title="Xác nhận mở buổi"
        description={(
          <>
            Mở <strong>{tenBuoi}</strong> của lớp <strong>{cohortLabel}</strong> ngay bây giờ? Học viên sẽ
            thấy link phòng học ngay khi anh/chị xác nhận.{" "}
            <strong>Không có cách hoàn tác trên web.</strong>
          </>
        )}
        confirm={{
          label: ketQua?.thuLai === true ? "Thử lại" : "Mở buổi",
          onClick: () => void moBuoi(),
          disabled: hetDuongGui,
          loading: dangGui,
          loadingText: "Đang mở…",
        }}
      >
        {ketQua !== null ? <InlineAlert tone="danger">{ketQua.text}</InlineAlert> : null}
      </Dialog>
    </div>
  );
}
