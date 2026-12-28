"use client";

/** `/quan-tri/usage-agy` — số câu Bé Thông gửi mỗi ngày so với giới hạn (giờ Việt Nam). Chỉ AA/SA, chỉ đọc. */

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { MeFailed } from "@/components/shell/MeFailed";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/ui/page-header";
import { ApiError, getAgyUsage } from "@/lib/api";
import { FORBIDDEN_QUAN_TRI } from "@/lib/messages";
import { laQuanTri } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";
import { useTuLg } from "@/lib/use-tu-lg";
import { cn } from "@/lib/utils";
import { KHUNG_HEP } from "@/lib/page-width";

/** Ngày dùng từ mốc này (% giới hạn ngày, đúng số hiển thị ở cột "% giới hạn") trở lên được tô màu cảnh báo. */
const NGUONG_CANH_BAO_PHAN_TRAM = 80;

function formatNgay(ngay: string): string {
  const [y, m, d] = ngay.split("-");
  return `${d}/${m}/${y}`;
}

function doMucDung(soCau: number, dailyCap: number): { phanTram: number | null; canhBao: boolean } {
  const phanTram = dailyCap > 0 ? Math.round((soCau / dailyCap) * 100) : null;
  return { phanTram, canhBao: phanTram !== null && phanTram >= NGUONG_CANH_BAO_PHAN_TRAM };
}

export default function QuanTriUsageAgyPage() {
  const router = useRouter();
  const session = useShellSession();
  const { me } = session;
  const tuLg = useTuLg();
  const state = useAsync(`quan-tri-usage-agy:${me === null ? "chua-co-me" : "co-me"}`, async () => {
    if (me === null) throw session.error ?? new Error("Không tải được thông tin tài khoản.");
    if (!laQuanTri(me.roles)) throw new ApiError(403, "forbidden", FORBIDDEN_QUAN_TRI);
    try {
      return await getAgyUsage();
    } catch (err) {
      if (err instanceof ApiError && (err.kind === "unauthorized" || err.kind === "forbidden")) throw err;
      throw new ApiError(err instanceof ApiError ? err.status : 0, "server", "Lỗi từ hệ thống, chưa tải được số liệu — thử lại.");
    }
  });

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (me === null) return <MeFailed />;
  if (state.status === "loading") return <main className={`${KHUNG_HEP} py-4`}><LoadingState /></main>;
  if (state.status === "error") {
    return <main className={`${KHUNG_HEP} py-4`}>{state.forbidden ? <ForbiddenState message={state.message} /> : <ErrorState message={state.message} onRetry={state.reload} />}</main>;
  }

  const { daily_cap: dailyCap, days } = state.data;
  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      <PageHeader
        back={{ href: "/quan-tri/he-thong", label: "Hệ thống" }}
        eyebrow="Quản trị"
        title="Lượt dùng Bé Thông"
        subtitle={`Số câu Bé Thông gửi mỗi ngày so với giới hạn (giờ Việt Nam), tối đa 30 ngày gần nhất có số liệu. Giới hạn hiện tại: ${dailyCap} câu/ngày.`}
      />
      <section aria-labelledby="usage-agy-heading" className="flex flex-col gap-3">
        <h2 id="usage-agy-heading" className="kieu-title-sm">Số câu mỗi ngày</h2>
        {days.length === 0 ? (
          <Card className="p-5">
            <EmptyState title="Bé Thông chưa gửi câu nào." />
          </Card>
        ) : tuLg ? (
          <Table caption="Số câu mỗi ngày và phần trăm so với giới hạn">
            <TableHead>
              <TableHeaderCell>Ngày</TableHeaderCell>
              <TableHeaderCell align="right">Số câu</TableHeaderCell>
              <TableHeaderCell align="right">% giới hạn</TableHeaderCell>
            </TableHead>
            <TableBody>
              {days.map((day) => {
                const { phanTram, canhBao } = doMucDung(day.so_cau, dailyCap);
                return (
                  <TableRow key={day.ngay} className={cn(canhBao && "bg-warning-fill")}>
                    <TableCell>{formatNgay(day.ngay)}</TableCell>
                    <TableCell align="right" className="tabular-nums">{day.so_cau}</TableCell>
                    <TableCell align="right" className={cn("tabular-nums", canhBao ? "font-semibold text-warning-ink" : "text-text-secondary")}>
                      {phanTram === null ? "—" : `${phanTram}%`}
                      {canhBao ? <span className="sr-only"> (gần chạm giới hạn)</span> : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {days.map((day) => {
              const { phanTram, canhBao } = doMucDung(day.so_cau, dailyCap);
              return (
                <li key={day.ngay}>
                  <Card className={cn("p-4", canhBao && "bg-warning-fill")}>
                    <p className="kieu-than-strong">{formatNgay(day.ngay)}</p>
                    <dl className="mt-2 grid grid-cols-2 gap-3 kieu-body-admin">
                      <div>
                        <dt className="text-text-secondary">Số câu</dt>
                        <dd className="tabular-nums">{day.so_cau}</dd>
                      </div>
                      <div>
                        <dt className="text-text-secondary">% giới hạn</dt>
                        <dd className={cn("tabular-nums", canhBao && "font-semibold text-warning-ink")}>
                          {phanTram === null ? "—" : `${phanTram}%`}
                          {canhBao ? <span className="sr-only"> (gần chạm giới hạn)</span> : null}
                        </dd>
                      </div>
                    </dl>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </ReadyMain>
  );
}
