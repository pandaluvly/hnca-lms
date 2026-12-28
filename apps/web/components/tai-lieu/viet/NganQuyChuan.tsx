"use client";

/**
 * Ngăn phải "Quy chuẩn viết bài" của trình soạn (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H10, Figma 563:6647): 480px cao hết màn trên lớp phủ tối,
 * dưới 640px chiếm cả chiều rộng. Ba nhóm chữ tĩnh tóm từ `.ai/QUY-CHUAN-BAI-VIET.md` §1–§3.
 *
 * Hành vi như hộp thoại (`role="dialog"`, tên từ tiêu đề, Tab xoay vòng, khoá cuộn nền): Esc, bấm lớp phủ hoặc "Đóng" thì đóng và
 * trả focus về nút mở (`nutMo`). Vào/ra cùng một hướng (`hn-panel-vao`/`hn-panel-ra`); giảm chuyển động chỉ còn mờ dần.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { dichPortal } from "@/lib/dich-portal";
import { MOTION_BASE_MS } from "@/lib/motion";
import { useModalBehavior } from "@/lib/use-modal-behavior";

interface NhomQuyChuan {
  readonly tieuDe: string;
  readonly muc: readonly string[];
}

const NHOM_QUY_CHUAN: readonly NhomQuyChuan[] = [
  {
    tieuDe: "Định dạng (máy dựa vào để Bé Thông đọc đúng)",
    muc: [
      "Tên bài 5–150 ký tự, nói rõ việc gì.",
      "Chỉ dùng tiêu đề H2 (mục) và H3 (mục con).",
      "Tên mục tự đủ nghĩa khi đứng riêng, từ 3 chữ trở lên.",
      "Bài từ 300 chữ có ít nhất 2 mục H2; mỗi mục nên dưới 500 chữ.",
      "Bảng tối đa 6 cột. Mẫu cho người đọc chép đặt trong khối code.",
      "Ảnh có chú thích 1–2 câu. Không dùng sơ đồ mermaid, không HTML.",
    ],
  },
  {
    tieuDe: "An toàn và riêng tư (vi phạm thì bài cần sửa)",
    muc: [
      "Không tên, số điện thoại, email, ảnh mặt của khách, nhân viên, học viên khác.",
      "Không mật khẩu, khoá, mã OTP, số tài khoản, mã QR thanh toán.",
      "Không địa chỉ IP, tên máy chủ, đường dẫn máy, ID thư mục Drive.",
      "Không link giới thiệu (affiliate), quảng cáo bán hàng.",
      "Không chép nguyên văn sách, khoá học trả phí; trích ngắn thì ghi nguồn.",
    ],
  },
  {
    tieuDe: "Giọng văn",
    muc: [
      "Giọng văn là của anh/chị: cách xưng hô, cách kể tự chọn. Quy chuẩn chỉ kiểm định dạng và an toàn.",
      "Kể chuyện xưng “mình”, “tôi” thì ghi tên người kể ở đầu đoạn.",
    ],
  },
];

export function NganQuyChuan({
  open,
  onClose,
  nutMo,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Nút đã mở ngăn: nhận lại focus khi ngăn đóng, kể cả trình duyệt không focus nút khi bấm (Safari). */
  readonly nutMo: RefObject<HTMLElement | null>;
}) {
  const ngan = useRef<HTMLDivElement>(null);
  const nutDong = useRef<HTMLButtonElement>(null);
  const idTieuDe = useId();
  /** `mousedown` bắt đầu trên chính lớp phủ; `click` chỉ đóng khi cả hai đầu đều ở lớp phủ (kéo bôi chữ từ trong ngăn ra không đóng). */
  const nhanChuotTrenLopPhu = useRef(false);
  const [dich, setDich] = useState<HTMLElement | null>(null);
  // Ngăn ở lại thêm một `--motion-duration-base` sau khi đóng để chạy animation ra.
  const [dangRa, setDangRa] = useState(false);
  const daMo = useRef(false);

  useLayoutEffect(() => {
    if (open) setDich(dichPortal());
  }, [open]);

  useEffect(() => {
    if (open) {
      daMo.current = true;
      setDangRa(false);
      return;
    }
    if (!daMo.current) return;
    daMo.current = false;
    setDangRa(true);
    nutMo.current?.focus();
    const hen = setTimeout(() => setDangRa(false), MOTION_BASE_MS);
    return () => clearTimeout(hen);
  }, [open, nutMo]);

  // Focus về nút mở do effect trên tự làm; hook chỉ lo Tab, Esc, khoá cuộn và focus vào ngăn.
  useModalBehavior({ active: open && dich !== null, containerRef: ngan, onEscape: onClose, initialFocusRef: nutDong, restoreFocus: false });

  if ((!open && !dangRa) || dich === null) return null;

  const nhanChuot = (event: MouseEvent<HTMLDivElement>) => {
    nhanChuotTrenLopPhu.current = event.target === event.currentTarget;
  };
  const bamLopPhu = (event: MouseEvent<HTMLDivElement>) => {
    const hopLe = nhanChuotTrenLopPhu.current && event.target === event.currentTarget;
    nhanChuotTrenLopPhu.current = false;
    if (hopLe && open) onClose();
  };

  return createPortal(
    // Chuột là đường phụ để đóng; bàn phím đã có Esc và nút "Đóng", nên lớp phủ không cần là phần tử focus được.
    <div
      role="presentation"
      onMouseDown={nhanChuot}
      onClick={bamLopPhu}
      className="fixed inset-0 z-[var(--z-modal)] flex justify-end bg-overlay-scrim"
    >
      <div
        ref={ngan}
        role="dialog"
        aria-modal="true"
        aria-labelledby={idTieuDe}
        tabIndex={-1}
        inert={!open}
        className={`${open ? "hn-panel-vao" : "hn-panel-ra"} flex h-full w-full flex-col gap-5 overflow-y-auto border-l border-border bg-card p-6 text-card-foreground shadow-elevation-2 sm:w-[var(--hnca-ngan-quy-chuan)]`}
      >
        <div className="flex items-center gap-3">
          <h2 id={idTieuDe} className="m-0 flex-1 kieu-title-sm text-foreground">Quy chuẩn viết bài</h2>
          <Button ref={nutDong} variant="ghost" onClick={onClose}>Đóng</Button>
        </div>
        {NHOM_QUY_CHUAN.map((nhom) => (
          <section key={nhom.tieuDe} className="flex flex-col gap-2">
            <h3 className="m-0 kieu-body-strong text-foreground">{nhom.tieuDe}</h3>
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5 kieu-body-admin text-foreground">
              {nhom.muc.map((m) => <li key={m}>{m}</li>)}
            </ul>
          </section>
        ))}
      </div>
    </div>,
    dich,
  );
}
