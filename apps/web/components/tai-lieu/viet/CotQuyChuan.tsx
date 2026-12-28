"use client";

/**
 * Cột phải của trình soạn (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H8): nhóm bài, câu gợi ý "Hỏi Bé Thông", kết quả kiểm theo quy chuẩn,
 * "Sau khi gửi". Từ `xl` là cột 340 cạnh vùng soạn; dưới `xl` các thẻ xếp dưới vùng soạn và kết quả kiểm thu thành dải ở đầu trang
 * (`DaiKiemNgan`), bấm "Xem cả N mục" để mở danh sách.
 */

import { useState } from "react";
import { AlertCircle, AlertTriangle, Check } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Dropdown } from "@/components/ui/dropdown";
import { Textarea } from "@/components/ui/input";
import type { DongKiem } from "@/lib/bai-viet-quy-chuan";
import { NHOM_LOC } from "@/lib/tai-lieu";

const TRAN_GOI_Y = 300;

function BieuTuong({ mucDo }: { readonly mucDo: DongKiem["mucDo"] }) {
  if (mucDo === "ok") return <Check aria-hidden="true" strokeWidth={1.8} className="mt-0.5 size-4 shrink-0 text-success-ink" />;
  if (mucDo === "nhac") return <AlertTriangle aria-hidden="true" strokeWidth={1.8} className="mt-0.5 size-4 shrink-0 text-warning-ink" />;
  return <AlertCircle aria-hidden="true" strokeWidth={1.8} className="mt-0.5 size-4 shrink-0 text-danger-ink" />;
}

const TEN_MUC_DO: Readonly<Record<DongKiem["mucDo"], string>> = { ok: "Đạt", nhac: "Cần xem", chan: "Cần sửa" };

function DanhSachKiem({ dong }: { readonly dong: readonly DongKiem[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {dong.map((d) => (
        <li key={d.id} data-muc-do={d.mucDo} className="flex items-start gap-2 kieu-body-admin text-foreground">
          <BieuTuong mucDo={d.mucDo} />
          <span>
            <span className="sr-only">{TEN_MUC_DO[d.mucDo]}: </span>
            {d.chu}
          </span>
        </li>
      ))}
    </ul>
  );
}

const CAU_CHAN = "Quy chuẩn chỉ kiểm định dạng và an toàn. Giọng văn là của anh/chị.";

/**
 * Dải "Kiểm theo quy chuẩn" của màn hẹp (768, 390), ngay dưới đầu trang trình soạn. Còn điều cần xem ⇒ nền cảnh báo, chữ là điều đó
 * (hoặc số điều). Dưới `sm` dải tràn sát hai mép; khi còn điều cần xem thì bỏ chữ "Kiểm theo quy chuẩn:" ở mắt (trình đọc màn hình
 * vẫn đọc).
 */
export function DaiKiemNgan({ dong }: { readonly dong: readonly DongKiem[] }) {
  const [mo, setMo] = useState(false);
  const canXem = dong.filter((d) => d.mucDo !== "ok");
  const tomTat = canXem.length === 0 ? "đạt" : canXem.length === 1 ? (canXem[0]?.chu ?? "") : `${canXem.length} điều cần xem`;
  return (
    <section aria-label="Kiểm theo quy chuẩn" className="xl:hidden">
      <div
        className={`flex items-center gap-x-3 px-4 py-1 max-sm:-mx-4 sm:rounded-[var(--radius)] ${
          canXem.length === 0 ? "bg-surface-sunken text-foreground" : "bg-warning-fill text-warning-ink"
        }`}
      >
        {canXem.length === 0 ? null : <AlertTriangle aria-hidden="true" strokeWidth={1.8} className="size-4 shrink-0" />}
        <p role="status" className="m-0 min-w-0 flex-1 kieu-body-admin">
          <span className={canXem.length === 0 ? "font-semibold" : "font-semibold max-sm:sr-only"}>Kiểm theo quy chuẩn: </span>
          {tomTat}
        </p>
        <button
          type="button"
          aria-expanded={mo}
          onClick={() => setMo((m) => !m)}
          className="inline-flex min-h-11 shrink-0 items-center kieu-body-admin font-medium text-primary underline"
        >
          {mo ? "Thu gọn" : <span>{"Xem "}<span className="max-sm:sr-only">cả {dong.length} mục</span></span>}
        </button>
      </div>
      {mo ? (
        <div className="mt-2 flex flex-col gap-3 rounded-[var(--radius)] border border-border bg-card p-4">
          <DanhSachKiem dong={dong} />
          <p className="m-0 kieu-caption text-text-secondary">{CAU_CHAN}</p>
        </div>
      ) : null}
    </section>
  );
}

export function CotQuyChuan({
  nhom,
  onNhom,
  nhomKhoa,
  loiNhom,
  goiY,
  onGoiY,
  goiYKhoa,
  dong,
  laStaff,
  chiSua,
}: {
  readonly nhom: string | null;
  readonly onNhom: (nhom: string | null) => void;
  readonly nhomKhoa: boolean;
  readonly loiNhom: string | null;
  readonly goiY: string;
  readonly onGoiY: (goiY: string) => void;
  readonly goiYKhoa: boolean;
  readonly dong: readonly DongKiem[];
  readonly laStaff: boolean;
  /** Đang sửa bài đã đăng (học viên): bản sửa chờ duyệt, bản đang hiện giữ nguyên. */
  readonly chiSua: boolean;
}) {
  return (
    <aside aria-label="Thiết lập và kiểm tra bài" className="flex flex-col gap-5 xl:sticky xl:top-[calc(var(--hnca-topbar-cao,0px)+var(--hnca-dau-soan-cao,0px)+var(--spacing)*4)] xl:self-start">
      <Card className="flex flex-col gap-2 p-5">
        <label htmlFor="viet-nhom" className="kieu-body-strong text-foreground">Nhóm bài</label>
        <Dropdown
          id="viet-nhom"
          value={nhom ?? ""}
          placeholder="Chọn nhóm"
          disabled={nhomKhoa}
          options={NHOM_LOC.map((n) => ({ value: n.slug, label: n.label }))}
          onChange={(v) => onNhom(v === "" ? null : v)}
          controlClassName="min-h-[var(--hnca-control-md)]"
        />
        {loiNhom === null ? null : <p role="alert" className="m-0 kieu-caption text-danger-ink">{loiNhom}</p>}
        {laStaff ? null : (
          <p className="m-0 kieu-caption text-text-secondary">Bài của học viên mặc định vào “Chia sẻ từ học viên”. Người duyệt có thể đổi nhóm khi duyệt.</p>
        )}
        {nhomKhoa ? <p className="m-0 kieu-caption text-text-secondary">Nhờ người duyệt đổi.</p> : null}
      </Card>

      <Card className="flex flex-col gap-2 p-5">
        <h2 className="m-0 kieu-body-strong text-foreground">Hỏi Bé Thông</h2>
        <Textarea
          label="Câu gợi ý (không bắt buộc)"
          value={goiY}
          maxLength={TRAN_GOI_Y}
          disabled={goiYKhoa}
          rows={3}
          hint={
            goiYKhoa ? (
              "Nhờ người duyệt đổi."
            ) : (
              <span className="flex items-start justify-between gap-3">
                <span>Hiện ở cuối bài. Học viên bấm “Hỏi Bé Thông” thì câu này điền sẵn vào ô hỏi.</span>
                <span className="shrink-0 tabular-nums">{Array.from(goiY).length}/{TRAN_GOI_Y}</span>
              </span>
            )
          }
          onChange={(e) => onGoiY(e.target.value)}
        />
        <p className="m-0 kieu-caption text-text-secondary">Để trống thì cuối bài hiện câu chung: “Hỏi Bé Thông cách áp dụng bài này vào việc của anh/chị.”</p>
      </Card>

      <Card className="hidden flex-col gap-3 p-5 xl:flex">
        <h2 className="m-0 kieu-body-strong text-foreground">Kiểm theo quy chuẩn</h2>
        <DanhSachKiem dong={dong} />
        <p className="m-0 kieu-caption text-text-secondary">{CAU_CHAN}</p>
      </Card>

      <Card className="flex flex-col gap-2 p-5">
        <h2 className="m-0 kieu-body-strong text-foreground">Sau khi gửi</h2>
        <p className="m-0 kieu-body-admin text-text-secondary">
          {laStaff
            ? "Bài đăng ngay khi bấm Đăng."
            : chiSua
              ? "Bản sửa vào hàng chờ duyệt. Bản đang hiện vẫn là bản cũ tới khi được duyệt."
              : "Giảng viên hoặc quản trị duyệt rồi bài mới hiện trong Tài liệu. Anh/chị nhận thông báo khi bài được duyệt hoặc cần sửa."}
        </p>
      </Card>
    </aside>
  );
}
