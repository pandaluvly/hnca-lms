"use client";

/**
 * Nội dung trang tra cứu công khai `/chung-nhan/[ma]`: không cần đăng nhập. Mã không có và mã sai
 * dạng cùng hiện một câu "không tìm thấy" (API trả cùng một 404). Chứng nhận đã thu hồi chỉ hiện
 * trạng thái, mã và ngày thu hồi, không hiện tên.
 *
 * Mỗi kết quả là một thẻ: dải trạng thái trên cùng (biểu tượng + chữ, không chỉ dựa vào màu), rồi
 * thông tin. Thiết kế: Figma hnca, trang "06 Desktop", section "Tra cứu chứng nhận /chung-nhan/[ma]".
 */

import type { ReactNode } from "react";
import { Download, Search, ShieldCheck, ShieldX, type LucideIcon } from "lucide-react";
import { ApiError, lookupChungNhan } from "@/lib/api";
import { Card } from "@/components/ui/card";
import { ButtonLink } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useAsync } from "@/lib/use-async";
import { cn } from "@/lib/utils";
import { CHUNG_NHAN_LOOKUP_ERROR, CHUNG_NHAN_LOOKUP_NOT_FOUND } from "@/lib/messages";

function vnDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

type Tone = "hop-le" | "thu-hoi" | "khong-thay";

const TONE: Record<Tone, { band: string; ink: string; icon: LucideIcon }> = {
  "hop-le": { band: "bg-success-fill", ink: "text-success-ink", icon: ShieldCheck },
  "thu-hoi": { band: "bg-danger-fill", ink: "text-danger-ink", icon: ShieldX },
  "khong-thay": { band: "bg-surface-muted", ink: "text-text-secondary", icon: Search },
};

function KetQua({ tone, title, subtitle, children }: { tone: Tone; title: string; subtitle: string; children: ReactNode }) {
  const { band, ink, icon: Icon } = TONE[tone];
  return (
    <Card as="section" aria-label={title} className="overflow-hidden shadow-elevation-1">
      <div role="status" className={cn("flex items-center gap-3 px-5 py-4", band)}>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-pill)] bg-card">
          <Icon className={cn("size-[22px]", ink)} strokeWidth={2} aria-hidden="true" />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={cn("kieu-title-sm", ink)}>{title}</span>
          <span className="kieu-caption text-text-secondary">{subtitle}</span>
        </span>
      </div>
      <div className="flex flex-col gap-5 p-5 md:p-6">{children}</div>
    </Card>
  );
}

function ThongTin({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="divide-y divide-border rounded-[var(--radius)] bg-surface-muted px-4 py-1">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-4 py-3">
          <dt className="kieu-body-admin text-text-secondary">{label}</dt>
          <dd className="kieu-than-strong min-w-0 text-right tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ChungNhanLookup({ ma }: { ma: string }) {
  const state = useAsync(`chung-nhan-tra-cuu:${ma}`, async () => {
    try {
      return { found: true as const, data: await lookupChungNhan(ma) };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { found: false as const };
      throw error;
    }
  });

  if (state.status === "loading") return <LoadingState />;
  if (state.status === "error") return <ErrorState title="Chưa tra cứu được" message={CHUNG_NHAN_LOOKUP_ERROR} onRetry={state.reload} />;
  if (!state.data.found) {
    return (
      <KetQua tone="khong-thay" title="Không tìm thấy chứng nhận" subtitle="Không có chứng nhận nào mang mã này">
        <p className="kieu-than">{CHUNG_NHAN_LOOKUP_NOT_FOUND}</p>
        <ThongTin rows={[["Mã đã tra", ma]]} />
      </KetQua>
    );
  }

  const cert = state.data.data;
  if (cert.trang_thai === "da_thu_hoi") {
    const rows: [string, string][] = [["Mã chứng nhận", cert.ma]];
    if (cert.thu_hoi_ngay !== null) rows.push(["Ngày thu hồi", vnDate(cert.thu_hoi_ngay)]);
    return (
      <KetQua tone="thu-hoi" title="Chứng nhận đã bị thu hồi" subtitle="Chứng nhận này không còn hiệu lực">
        <p className="kieu-than">
          Chứng nhận này đã bị thu hồi và không còn giá trị xác nhận. Liên hệ Hưng Nghiệp Cùng AI nếu cần xác minh thêm.
        </p>
        <ThongTin rows={rows} />
      </KetQua>
    );
  }

  return (
    <KetQua tone="hop-le" title="Chứng nhận hợp lệ" subtitle="Xác thực bởi Hưng Nghiệp Cùng AI">
      <div className="flex flex-col items-center gap-1 text-center">
        <p className="kieu-label-sm uppercase text-text-tertiary">Cấp cho</p>
        <p className="kieu-display tabular-nums text-balance break-words">{cert.ho_ten}</p>
        <p className="kieu-than text-text-secondary">đã hoàn thành khoá học</p>
        <p className="kieu-headline text-balance text-text-brand">{cert.ten_khoa}</p>
      </div>
      <ThongTin
        rows={[
          ["Lớp", cert.ten_lop],
          ["Số buổi", String(cert.so_buoi)],
          ["Thời gian", `${vnDate(cert.ngay_bat_dau)} – ${vnDate(cert.ngay_ket_thuc)}`],
          ["Ngày cấp", vnDate(cert.ngay_cap)],
          ["Mã chứng nhận", cert.ma],
        ]}
      />
      <div className="flex flex-col gap-3">
        <h2 className="kieu-label-sm uppercase text-text-tertiary">Người ký</h2>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-3">
          {cert.nguoi_ky.map((signer) => (
            <li key={`${signer.ho_ten}-${signer.chuc_danh}`} className="flex min-w-0 flex-col gap-0.5">
              <span className="kieu-than-strong break-words">{signer.ho_ten}</span>
              <span className="kieu-caption text-text-secondary">{signer.chuc_danh}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-col items-center gap-3">
        <ButtonLink size="lg" href={`/v1/chung-nhan/${encodeURIComponent(cert.ma)}/pdf`}>
          <Download aria-hidden="true" />
          Tải chứng nhận (PDF)
        </ButtonLink>
        <p className="kieu-caption text-center text-text-tertiary">Mã in trên chứng nhận phải trùng với mã ở trên.</p>
      </div>
    </KetQua>
  );
}
