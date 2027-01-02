"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, ForbiddenState, ReadyMain, StaffSessionsLoadingState } from "@/components/ui/states";
import { formatSessionDay, timezoneLabel } from "@/lib/format";
import type { StaffCohort, StaffCohortSession } from "@/lib/schemas";
import { cohortStatusBadge } from "@/lib/status";
import { useShellSession } from "@/lib/shell-session";
import { buoiDaKetThuc, taiLopStaff, useStaffNow } from "@/lib/staff-cohort-load";
import { cauThieuNhanSu } from "@/lib/staff-session";
import { useAsync } from "@/lib/use-async";
import { CohortTabs, useChonThe } from "./CohortTabs";
import { StaffSessionItem } from "./StaffSessionItem";
import { SurveyResults } from "@/components/khao-sat/SurveyResults";
import { KHUNG_HEP } from "@/lib/page-width";

/** Số buổi "Sắp tới" hiện sẵn; phần còn lại mở bằng "Xem thêm". */
const SO_BUOI_SAP_TOI_HIEN_SAN = 3;

/** Số mục hàng thẻ hiện thành viên thuốc; mục thứ 3 trở đi vào "Thêm" (`SPEC-giao-dien-phase1 §3.5`). */
const SO_THE_HIEN_SAN = 2;

/** Quản trị có thêm hai thẻ riêng (Nhân sự, Cài đặt) nên hiện ba mục: Buổi học · Nhân sự · Cài đặt, còn lại vào "Thêm". */
const SO_THE_HIEN_SAN_QUAN_TRI = 3;

/** Nút của khối Thiếu nhân sự ở trang quản trị: chuyển sang thẻ "Nhân sự" (`?the=nhan-su`). */
function NutPhanCongNhanSu() {
  const chonThe = useChonThe();
  if (chonThe === null) return null;
  return (
    <Button variant="secondary" size="lg" className="mt-4 sm:w-auto" onClick={() => chonThe("nhan-su")}>
      Phân công nhân sự
    </Button>
  );
}

/**
 * Lịch buổi của MỘT lớp, góc nhìn staff — khung dùng chung `/giang-vien/[id]`
 * và `/quan-tri/[id]` (`SPEC-web-ui-staff §5.2`).
 *
 * ── BA LỜI GỌI, KHÔNG PHẢI MỘT ──
 *
 * | Cần gì | Lấy ở |
 * |---|---|
 * | Danh sách buổi | R-39 |
 * | `code`/`title`/**`timezone`** của lớp | **R-16** — R-39 KHÔNG trả metadata lớp |
 * | `roles` + tên người dùng | R-01 `/v1/me` |
 *
 * **Deep-link / F5 phải chạy** (S-18): người mở thẳng `/quan-tri/12` không đi qua
 * màn danh sách, nên KHÔNG được trông vào state truyền từ màn trước. Mỗi lần vào
 * là gọi lại cả ba.
 *
 * `getStaffCohorts()` **đi hết cursor** — đây là chỗ S-25 đo: một lớp nằm ở TRANG
 * THỨ HAI của R-16 mà client dừng ở trang đầu sẽ mất tiêu đề và **rơi về múi giờ
 * máy**, tức hiện SAI GIỜ mà không báo lỗi. S-18 và S-21 tách riêng thì cả hai
 * vẫn xanh — phải gộp mới bắt được.
 */
export function StaffSessionsScreen({
  cohortId,
  basePath,
  selfPacedLayout = false,
  backHref,
  backLabel,
  forbiddenMessage,
  forbiddenRoleMessage,
  adminGateMessage,
  studentHref,
  documents,
  zaloLinkStatus,
  chungNhan,
  sanSang,
  nhanSu,
  caiDat,
}: {
  cohortId: string;
  basePath: "/giang-vien" | "/quan-tri";
  selfPacedLayout?: boolean;
  backHref?: "/giang-vien/lop" | "/quan-tri/lop";
  backLabel: string;
  /** 403 do **R-39** (`CohortResourceGuard`) — không được phân công LỚP NÀY. */
  forbiddenMessage: string;
  /**
   * 403 do **R-16** — tài khoản không đọc được bề mặt staff, tức thiếu VAI.
   *
   * ⚠️ Hai câu, không phải một. Bản trước dùng chung câu "không được phân công
   * lớp này" cho cả hai nguồn ⇒ tài khoản thiếu vai bị bảo đi hỏi quản trị viên
   * gán lớp, trong khi gán bao nhiêu lớp cũng không sửa được vấn đề. Review độc
   * lập A3 bắt đúng lỗi này HAI LẦN: lần đầu ở màn danh sách, lần sau ở đây.
   */
  forbiddenRoleMessage: string;
  /**
   * CỔNG VAI của nhánh URL (`§5.2` **mục 0**) — chạy TRƯỚC bảng R-16/R-39.
   *
   * ⚠️ **THIẾU MỤC NÀY THÌ BẢNG R-16/R-39 CHO RA MÀN SAI, KHÔNG PHẢI MÀN THIẾU.**
   * Ca cụ thể: giảng viên **đã được gán lớp X** mở `/quan-tri/X`. R-16 trả 200
   * (họ thấy lớp đó thật) VÀ R-39 trả 200 (guard cho qua vì có phân công) ⇒ theo
   * bảng là "màn bình thường" ⇒ **màn quản trị kèm nút [Mở buổi ngay] hiện ra cho
   * giảng viên**. Không phép kiểm DỮ LIỆU nào chặn được — hai phép kiểm đó trả
   * lời câu *"có được xem lớp này không"*, còn mục 0 trả lời *"có được đứng ở màn
   * quản trị không"*.
   *
   * Không phải lỗ bảo mật (backend vẫn 403 cho lệnh release), nhưng là ngõ cụt
   * **tệ hơn cả không có nút**: thấy nút, bấm, rồi ăn lỗi. S-29 đo ca này; lưu ý
   * S-29 canh ĐÚNG màn này: gỡ cổng vai khỏi riêng đây thì chỉ S-29 đỏ, S-03
   * (màn danh sách) vẫn xanh — và ngược lại. Gỡ ở cả hai thì cả hai đỏ.
   */
  adminGateMessage?: string;
  /** Lối vào roster của chính lớp đang xem — mục "Học viên" cùng hàng thẻ (link, ngoài tablist). */
  studentHref?: string;
  /**
   * Khối "Tài liệu Bé Thông" — thẻ thứ hai cạnh thẻ "Buổi học" (`DC-redesign-phase4 §4.5`). Chỉ
   * hiện ở màn bình thường, không hiện cạnh màn 403/lỗi. Không truyền ⇒ không có thanh thẻ.
   */
  documents?: ReactNode;
  /** Khối "Đã nhắn Bé Thông x/y" — thẻ cuối, cạnh "Tài liệu Bé Thông". Cần `documents` để có thanh thẻ. */
  zaloLinkStatus?: ReactNode;
  /** Tab "Chứng nhận" (chỉ trang quản trị). */
  chungNhan?: ReactNode;
  /** Khung "Sẵn sàng khai giảng" (chỉ trang quản trị): nằm trong thẻ đầu trang, trên hàng thẻ. Cần `documents` để có hàng thẻ. */
  sanSang?: ReactNode;
  /** Thẻ "Nhân sự" (chỉ trang quản trị): phân công mặc định và từng buổi. */
  nhanSu?: (args: { sessions: StaffCohortSession[]; timeZone: string; now: Date; reload: () => void }) => ReactNode;
  /** Thẻ "Cài đặt" (chỉ trang quản trị): link nhóm Zalo, cho phép hỏi Bé Thông. Cần đọc được thông tin lớp. */
  caiDat?: (args: { cohort: StaffCohort; reload: () => void }) => ReactNode;
}) {
  const router = useRouter();
  // Chỉ nhánh `/quan-tri` truyền cổng vai; các khác biệt giữa trang quản trị và giảng viên (nhân sự, chip lớp) theo đó.
  const quanTri = adminGateMessage !== undefined;

  const session = useShellSession();
  // Khoá theo việc đã có `me` hay chưa: `/v1/me` hỏng rồi tải lại được thì màn tự tải lại.
  const state = useAsync(`staff-sessions:${basePath}:${cohortId}:${session.me === null ? "chua-co-me" : "co-me"}`, () =>
    taiLopStaff(cohortId, session, { phamVi: forbiddenMessage, vai: forbiddenRoleMessage, congVai: adminGateMessage }),
  );

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  // `/v1/me` hỏng ở màn có cổng vai: thử lại phải tải lại cả `me`.
  const retry = () => {
    if (session.me === null) session.reload();
    state.reload();
  };

  // Đồng hồ: "buổi đã kết thúc" tự đúng theo thời gian thật, không cần F5.
  const now = useStaffNow();

  // Số buổi "Sắp tới" gom sau "Xem thêm" đang mở hay đóng.
  const [sapToiMo, setSapToiMo] = useState(false);

  if (state.status === "loading")
    return (
      <main className={`${KHUNG_HEP} flex flex-col gap-5 py-4`}>
        <StaffSessionsLoadingState />
      </main>
    );

  if (state.status === "error")
    return (
      <main className={`${KHUNG_HEP} flex flex-col gap-5 py-4`}>
        {/* Luật ưu tiên mục 2: R-39 trả 403 ⇒ màn 403, BẤT KỂ R-16 nói gì. R-39
            là cái mang phép kiểm phạm vi thật (`CohortResourceGuard`,
            `audience:"staff"`); R-16 chỉ là nguồn metadata. Lấy R-16 làm căn cứ
            quyền là tự dựng phép kiểm quyền thứ hai ở client — §4.2 cấm. */}
        {state.forbidden ? (
          // `state.message` ở nhánh này là câu do CHÍNH màn này chọn theo nguồn
          // 403 (xem `nemTheoThangUuTien`), không phải câu của `api.ts`.
          <ForbiddenState message={state.message} />
        ) : (
          // Mục 4: một lời gọi hỏng ⇒ màn lỗi có [Thử lại]. KHÔNG hiển thị một
          // nửa màn rồi im lặng về nửa còn lại.
          <ErrorState message={state.message} onRetry={retry} />
        )}
      </main>
    );

  const { cohort, sessions } = state.data;

  // R-16 tải xong mà không có lớp, R-39 cũng không có buổi nào ⇒ mã lớp không có thật. Admin rơi vào đây vì
  // `CohortResourceGuard` bypass admin mà không kiểm lớp tồn tại. S-13.
  if (cohort === null && sessions.length === 0)
    return (
      <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
        <Card className="p-5">
          <EmptyState
            title="Không tìm thấy lớp này"
            description="Anh/chị kiểm tra lại đường dẫn, hoặc chọn lớp trong danh sách."
            action={
              <Link href={backHref ?? basePath} className="kieu-label inline-flex min-h-11 min-w-11 items-center justify-center text-primary underline">
                Về danh sách lớp
              </Link>
            }
          />
        </Card>
      </ReadyMain>
    );

  // Mục 3: R-16 không thấy lớp nhưng R-39 CÓ buổi ⇒ KHÔNG hiện 403, KHÔNG chặn màn. Tiêu đề lùi về `Lớp #<id>`
  // kèm dòng phụ — CẤM vẽ tiêu đề rỗng rồi vẫn hiện danh sách buổi bên dưới như không có chuyện gì. S-28.

  // Giờ hiển thị theo `timezone` CỦA LỚP, không theo giờ máy người xem (S-19):
  // admin ngồi múi khác mà đọc "20:00" theo giờ máy mình là mở buổi nhầm giờ.
  // Không thấy lớp ⇒ không biết múi giờ ⇒ nói ra bằng dòng phụ, không đoán.
  const tz = cohort?.timezone ?? "UTC";
  const selfPaced = selfPacedLayout && cohort?.delivery_mode === "self_paced";
  const sessionsForDisplay = selfPaced
    ? [...sessions].sort((a, b) => a.lesson.order_index - b.lesson.order_index)
    : sessions;

  // `now === null` chỉ là khung hình đầu trước khi effect đồng hồ chạy; dữ liệu về sau đó nên thực tế luôn có `now`.
  const mocGio = now ?? new Date();
  const daKetThuc = (s: StaffCohortSession): boolean => buoiDaKetThuc(s, mocGio);

  const renderBuoi = (s: StaffCohortSession) => (
    <StaffSessionItem
      key={s.id}
      session={s}
      timeZone={tz}
      selfPaced={selfPaced}
      now={now}
      href={`${basePath}/${encodeURIComponent(cohortId)}/buoi/${s.id}`}
    />
  );

  // Câu múi giờ ghi MỘT lần cho cả màn, ở chân thẻ cuối cùng đang hiện (`SPEC-giao-dien-phase1 §2.2`).
  const cauMuiGio = <p className="kieu-caption mt-3 text-text-tertiary">Tất cả giờ theo {timezoneLabel(tz)}.</p>;

  let danhSachBuoi: ReactNode;
  if (sessionsForDisplay.length === 0) {
    // §6.1 — RỖNG THẬT: lớp có thật nhưng chưa xếp buổi. R-39 trả 200 mảng rỗng (KHÁC R-03, vốn trả 404).
    danhSachBuoi = (
      <SectionCard title={selfPaced ? "Bài học" : "Buổi học"}>
        <EmptyState
          title={selfPaced ? "Lớp tự học này chưa có bài học nào" : "Lớp này chưa có buổi học nào"}
          description={selfPaced ? "Nội dung tự học sẽ hiện khi lớp có bài học." : "Buổi học được xếp qua API; màn xếp lịch trên web chưa làm."}
        />
      </SectionCard>
    );
  } else if (selfPaced) {
    danhSachBuoi = (
      <SectionCard title="Bài học">
        <ul className="m-0 list-none p-0">{sessionsForDisplay.map(renderBuoi)}</ul>
      </SectionCard>
    );
  } else {
    const daDienRa = sessionsForDisplay.filter(daKetThuc);
    const sapToi = sessionsForDisplay.filter((s) => !daKetThuc(s));
    const sapToiHien = sapToiMo ? sapToi : sapToi.slice(0, SO_BUOI_SAP_TOI_HIEN_SAN);
    const soBuoiGom = sapToi.length - SO_BUOI_SAP_TOI_HIEN_SAN;
    // Khối "Thiếu nhân sự" thay cho chip lặp ở từng buổi. Quản trị thêm nút sang thẻ "Nhân sự"; giảng viên thì được
    // nhắc rằng việc phân công nằm ở bên Quản trị.
    const cauThieu = cauThieuNhanSu(sessions);
    danhSachBuoi = (
      <>
        {cauThieu === null ? null : (
          <section aria-label="Thiếu nhân sự" className="rounded-[var(--radius-lg)] bg-warning-fill p-5">
            <p className="kieu-label-sm uppercase text-warning-ink">Thiếu nhân sự</p>
            <p className="kieu-than mt-2 text-foreground">{quanTri ? cauThieu : `${cauThieu} Quản trị phân công ở trang lớp bên Quản trị.`}</p>
            {quanTri ? <NutPhanCongNhanSu /> : null}
          </section>
        )}
        {daDienRa.length > 0 ? (
          <SectionCard title="Đã diễn ra">
            <ul className="m-0 list-none p-0">{daDienRa.map(renderBuoi)}</ul>
            {sapToi.length === 0 ? cauMuiGio : null}
          </SectionCard>
        ) : null}
        {sapToi.length > 0 ? (
          <SectionCard title="Sắp tới">
            <ul className="m-0 list-none p-0">{sapToiHien.map(renderBuoi)}</ul>
            {soBuoiGom > 0 ? (
              <button
                type="button"
                aria-expanded={sapToiMo}
                onClick={() => setSapToiMo((mo) => !mo)}
                className="kieu-label mt-2 inline-flex min-h-11 items-center text-primary"
              >
                {sapToiMo ? "Thu gọn" : `Xem thêm ${soBuoiGom} buổi →`}
              </button>
            ) : null}
            {cauMuiGio}
          </SectionCard>
        ) : null}
      </>
    );
  }

  // "9 buổi · T3, 20/10 – T7, 07/11": đếm và khoảng ngày theo đúng danh sách đang hiện, ngày theo múi giờ của lớp.
  const theoGio = [...sessions].sort((a, b) => new Date(a.session_date).getTime() - new Date(b.session_date).getTime());
  const dau = theoGio[0];
  const cuoi = theoGio[theoGio.length - 1];
  const phuDeBuoi = selfPaced
    ? cohort?.self_paced_pace_days === null
      ? "Lớp tự học"
      : `Lớp tự học · nhịp gợi ý ${cohort?.self_paced_pace_days} ngày/bài`
    : dau === undefined || cuoi === undefined
      ? undefined
      : theoGio.length === 1
        ? `1 buổi · ${formatSessionDay(dau.session_date, tz, mocGio)}`
        : `${theoGio.length} buổi · ${formatSessionDay(dau.session_date, tz, mocGio)} – ${formatSessionDay(cuoi.session_date, tz, mocGio)}`;
  // Trang quản trị mở đầu phụ đề bằng sĩ số: "0/10 học viên · 9 buổi · T3, 20/10 – T7, 07/11".
  const phuDeSiSo =
    quanTri && cohort !== null && Number.isFinite(cohort.enrolled_count) && Number.isFinite(cohort.capacity)
      ? `${cohort.enrolled_count}/${cohort.capacity} học viên`
      : undefined;
  const phuDe = [phuDeSiSo, phuDeBuoi].filter((ve): ve is string => ve !== undefined).join(" · ") || undefined;

  // Thẻ đầu trang: ← quay lại · eyebrow mã lớp · tên lớp · phụ đề · hàng thẻ.
  const dauTrang = (hangThe: ReactNode, khungSanSang: ReactNode = null) => (
    <PageHeader
      back={{ href: backHref ?? basePath, label: backLabel }}
      eyebrow={cohort?.code}
      title={cohort?.title ?? `Lớp #${cohortId}`}
      titleClassName="break-words"
      subtitle={phuDe}
      chip={quanTri && cohort !== null ? <Badge badge={cohortStatusBadge(cohort.status)} /> : undefined}
    >
      {cohort === null ? (
        <p className="kieu-caption text-warning-ink">Không đọc được thông tin lớp. Giờ bên dưới hiển thị theo UTC.</p>
      ) : null}
      {studentHref !== undefined && documents === undefined ? (
        <Link href={studentHref} className="kieu-label inline-flex min-h-11 items-center text-primary">Học viên</Link>
      ) : null}
      {khungSanSang}
      {hangThe}
    </PageHeader>
  );

  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      {documents === undefined ? (
        <>
          {dauTrang(null)}
          {danhSachBuoi}
        </>
      ) : (
        <CohortTabs
          maxVisible={nhanSu !== undefined && caiDat !== undefined ? SO_THE_HIEN_SAN_QUAN_TRI : SO_THE_HIEN_SAN}
          header={(hangThe) => dauTrang(hangThe, quanTri ? sanSang : null)}
          panelClassName="flex flex-col gap-5"
          tabs={[
            { key: "buoi-hoc", label: selfPaced ? "Bài học" : "Buổi học", content: danhSachBuoi },
            ...(nhanSu === undefined
              ? []
              : [{ key: "nhan-su", label: "Nhân sự", content: nhanSu({ sessions, timeZone: tz, now: mocGio, reload: state.reload }) }]),
            ...(caiDat === undefined
              ? []
              : [{
                  key: "cai-dat",
                  label: "Cài đặt",
                  content: cohort === null ? (
                    <Card className="p-5">
                      <EmptyState title="Chưa đọc được thông tin lớp" description="Cài đặt của lớp cần thông tin lớp. Hãy tải lại trang." />
                    </Card>
                  ) : caiDat({ cohort, reload: state.reload }),
                }]),
            { key: "tai-lieu", label: "Tài liệu Bé Thông", content: documents },
            { key: "khao-sat", label: "Khảo sát", content: <SurveyResults cohortId={cohortId} sessions={sessions} /> },
            ...(zaloLinkStatus === undefined ? [] : [{ key: "be-thong", label: "Đã nhắn Bé Thông", content: zaloLinkStatus }]),
            ...(chungNhan === undefined ? [] : [{ key: "chung-nhan", label: "Chứng nhận", content: chungNhan }]),
          ]}
          links={studentHref !== undefined ? [{ href: studentHref, label: "Học viên" }] : []}
        />
      )}
    </ReadyMain>
  );
}
