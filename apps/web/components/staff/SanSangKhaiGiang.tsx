"use client";

/**
 * Khung "Sẵn sàng khai giảng" của `/quan-tri/[cohortId]` (`docs/spec/SPEC-san-sang-khai-giang.md`): các việc quản trị cần xong
 * trước buổi đầu tiên. Nằm trong thẻ đầu trang, trên hàng thẻ; ẩn khi buổi đầu tiên đã tới giờ. Mỗi mục có biểu tượng
 * VÀ chữ trạng thái ("Đã xong", "Còn thiếu", "Lưu ý"), một câu nêu việc cụ thể, và lối sang thẻ sửa nếu việc nằm ở một thẻ của trang.
 */

import { useId, useState } from "react";
import { AlertCircle, CheckCircle2, type LucideIcon } from "lucide-react";
import { Card, CardHeader } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { getCohortSanSangKhaiGiang } from "@/lib/api";
import type { SanSangMa, SanSangMuc } from "@/lib/schemas";
import { useAsync } from "@/lib/use-async";
import { cn } from "@/lib/utils";
import { useChonThe } from "./CohortTabs";

type TrangThai = SanSangMuc["trang_thai"];

const TRANG_THAI: Record<TrangThai, { nhan: string; Icon: LucideIcon; mau: string }> = {
  dat: { nhan: "Đã xong", Icon: CheckCircle2, mau: "text-success-ink" },
  thieu: { nhan: "Còn thiếu", Icon: AlertCircle, mau: "text-danger-ink" },
  luu_y: { nhan: "Lưu ý", Icon: AlertCircle, mau: "text-warning-ink" },
};

/** Số buổi nêu tên trong một câu; quá số này thì gộp phần còn lại thành "và N buổi khác". */
const SO_BUOI_NEU_TEN = 6;

/** "Buổi 1, 2, 3" — số thứ tự buổi chưa huỷ theo ngày, đúng như API trả. */
export function cumBuoi(buoi: readonly number[]): string {
  if (buoi.length === 0) return "Có buổi";
  const hien = buoi.slice(0, SO_BUOI_NEU_TEN).join(", ");
  const du = buoi.length - SO_BUOI_NEU_TEN;
  return du > 0 ? `Buổi ${hien} và ${du} buổi khác` : `Buổi ${hien}`;
}

/** Câu nêu việc cụ thể của một mục theo trạng thái của nó. */
export function cauMuc(muc: SanSangMuc): string {
  const buoi = cumBuoi(muc.buoi ?? []);
  if (muc.trang_thai === "dat") return CAU_DAT[muc.ma];
  switch (muc.ma) {
    case "mo_ghi_danh":
      return "Lớp còn ở trạng thái nháp nên chưa nhận ghi danh.";
    case "lich_buoi":
      return "Lớp chưa có buổi học nào.";
    case "giang_vien":
      return "Lớp chưa có giảng viên chính.";
    case "phu_trach_buoi":
      return `${buoi} chưa có người phụ trách.`;
    case "zoom":
      return `${buoi} chưa có phòng Zoom và lớp chưa bật Zoom tự động.`;
    case "nhom_zalo":
      return "Lớp chưa có link mời nhóm Zalo.";
    case "bai_tap":
      return `${buoi} bật bài tập bắt buộc nhưng chưa có bài.`;
    case "khao_sat":
      return "Lớp chưa có khảo sát cuối khoá.";
    case "tai_lieu_tro_ly":
      return "Khoá và lớp đều chưa có tài liệu cho Bé Thông.";
  }
}

const CAU_DAT: Record<SanSangMa, string> = {
  mo_ghi_danh: "Lớp đã mở ghi danh.",
  lich_buoi: "Lớp đã có lịch buổi học.",
  giang_vien: "Lớp đã có giảng viên chính.",
  phu_trach_buoi: "Mọi buổi đã có người phụ trách.",
  zoom: "Mọi buổi đã có phòng Zoom.",
  nhom_zalo: "Lớp đã có link mời nhóm Zalo.",
  bai_tap: "Mọi buổi bắt buộc nộp bài đều đã có bài.",
  khao_sat: "Lớp đã có khảo sát cuối khoá.",
  tai_lieu_tro_ly: "Bé Thông đã có tài liệu để tra cứu.",
};

/** Mục nằm ở một thẻ của trang quản trị: khoá thẻ (`CohortTabs`) và nhãn lối sang thẻ đó. Mục không có thẻ thì không có lối. */
const LOI_SANG_THE: Partial<Record<SanSangMa, { the: string; nhan: string }>> = {
  giang_vien: { the: "nhan-su", nhan: "Phân công nhân sự" },
  phu_trach_buoi: { the: "nhan-su", nhan: "Phân công nhân sự" },
  nhom_zalo: { the: "cai-dat", nhan: "Nhập link nhóm Zalo" },
  bai_tap: { the: "buoi-hoc", nhan: "Xem các buổi" },
  tai_lieu_tro_ly: { the: "tai-lieu", nhan: "Tải tài liệu lên" },
};

function DongMuc({ muc }: { muc: SanSangMuc }) {
  const chonThe = useChonThe();
  const { nhan, Icon, mau } = TRANG_THAI[muc.trang_thai];
  const loi = muc.trang_thai === "dat" ? undefined : LOI_SANG_THE[muc.ma];
  return (
    <li className="border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0">
      <p className={cn("kieu-body-admin-strong flex items-center gap-1.5", mau)}>
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {nhan}
      </p>
      <p className="kieu-than mt-1 text-foreground">{cauMuc(muc)}</p>
      {loi !== undefined && chonThe !== null ? (
        <button
          type="button"
          onClick={() => chonThe(loi.the)}
          className="kieu-label -ml-1 mt-1 inline-flex min-h-11 items-center px-1 text-primary"
        >
          {loi.nhan} →
        </button>
      ) : null}
    </li>
  );
}

function KhungNoiDung({ muc }: { muc: SanSangMuc[] }) {
  const soThieu = muc.filter((m) => m.trang_thai === "thieu").length;
  const soLuuY = muc.filter((m) => m.trang_thai === "luu_y").length;
  const xong = soThieu === 0;
  const [mo, setMo] = useState(false);
  const tieuDeId = useId();
  const danhSachId = useId();
  const hienDanhSach = !xong || mo;
  const tieuDe = xong ? "Lớp đã sẵn sàng khai giảng" : `Còn ${soThieu} việc trước khai giảng`;
  const IconTieuDe = xong ? CheckCircle2 : AlertCircle;
  return (
    <Card as="section" aria-labelledby={tieuDeId} className="p-4">
      <div className="flex items-start gap-2">
        <IconTieuDe aria-hidden="true" className={cn("mt-0.5 size-5 shrink-0", xong ? "text-success-ink" : "text-danger-ink")} />
        <CardHeader id={tieuDeId} title={tieuDe} className="mb-0" />
      </div>
      {xong && soLuuY > 0 ? (
        <p className="kieu-body-admin mt-1 text-text-secondary">Còn {soLuuY} mục cần lưu ý, không chặn việc khai giảng.</p>
      ) : null}
      {xong ? (
        <button
          type="button"
          aria-expanded={mo}
          aria-controls={danhSachId}
          onClick={() => setMo((m) => !m)}
          className="kieu-label -ml-1 mt-1 inline-flex min-h-11 items-center px-1 text-primary"
        >
          {mo ? "Thu gọn" : "Xem chi tiết"}
        </button>
      ) : null}
      <ul id={danhSachId} hidden={!hienDanhSach} className="m-0 mt-3 list-none p-0">
        {muc.map((m) => <DongMuc key={m.ma} muc={m} />)}
      </ul>
    </Card>
  );
}

export function SanSangKhaiGiang({ cohortId }: { cohortId: string }) {
  const state = useAsync(`san-sang-khai-giang:${cohortId}`, () => getCohortSanSangKhaiGiang(cohortId));
  if (state.status === "loading") return <div className="mb-3"><LoadingState /></div>;
  if (state.status === "error") {
    return (
      <div className="mb-3">
        <ErrorState
          title="Chưa tải được khung sẵn sàng khai giảng"
          message="Hãy thử lại. Phần còn lại của trang vẫn dùng được."
          onRetry={state.reload}
        />
      </div>
    );
  }
  if (state.data.da_bat_dau) return null;
  return <div className="mb-3"><KhungNoiDung muc={state.data.muc} /></div>;
}
