"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { MeFailed } from "@/components/shell/MeFailed";
import { InlineAlert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";
import { ErrorState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import { ApiError, getMyZaloLink, unlinkMyZaloLink, updateMyProfile } from "@/lib/api";
import type { DanhXung } from "@/lib/schemas";
import { SDT_TAKEN_MESSAGE, ZALO_ME_GENERIC_ERROR, ZALO_ME_NOT_FOUND } from "@/lib/messages";
import { capNhatGioiThieu, demKyTu, GIOI_THIEU_BAT_DAU_DEM, GIOI_THIEU_TOI_DA, soCoDauCham } from "@/lib/tai-lieu-tuong-tac";
import { cn } from "@/lib/utils";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

/**
 * DC-zalo-T1b Task 3 §"Quyết định thiết kế" mục 7 — mục "Zalo" trên `/ho-so`, tự quản liên kết của
 * CHÍNH mình (`GET`/`DELETE /v1/me/zalo-link`, không tham số `id`). Tải RIÊNG với hồ sơ (không gộp
 * vào hồ sơ lấy từ phiên của shell) — hai route khác nhau, lỗi một bên không được làm hỏng
 * bên kia (§6.3 cùng khuôn mọi màn khác).
 */
const CAU_HUONG_DAN_ZALO =
  "Để hỏi Bé Thông và nhận nhắc lịch qua Zalo: mở Zalo OA của HNCA, nhắn số điện thoại đã đăng ký học. Liên kết xong, trạng thái ở đây đổi thành “Đã liên kết”.";

function ZaloSection() {
  const router = useRouter();
  const state = useAsync("me-zalo-link", getMyZaloLink);
  const [dangGo, setDangGo] = useState(false);
  const [loi, setLoi] = useState<string | null>(null);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  async function guiGo() {
    if (dangGo) return;
    setDangGo(true);
    setLoi(null);
    try {
      await unlinkMyZaloLink();
      state.reload();
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      if (err instanceof ApiError && err.code === "ZALO_LINK_NOT_FOUND") {
        setLoi(ZALO_ME_NOT_FOUND);
        state.reload();
        return;
      }
      setLoi(ZALO_ME_GENERIC_ERROR);
    } finally {
      setDangGo(false);
    }
  }

  if (state.status === "loading") return null;
  if (state.status === "error") {
    if (state.unauthorized) return null;
    return (
      <Card>
        <CardBody>
          <ErrorState message={state.message} onRetry={state.reload} />
        </CardBody>
      </Card>
    );
  }

  return (
    <SectionCard title="Zalo" className="hn-vao-khoi">
      {state.data === null ? (
        <div className="flex flex-col items-start gap-3">
          <Badge badge={{ label: "Chưa liên kết", tone: "neutral" }} />
          <p className="kieu-body-admin text-muted-foreground">{CAU_HUONG_DAN_ZALO}</p>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-3">
          <Badge badge={{ label: "Đã liên kết", tone: "success" }} />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="secondary" loading={dangGo} loadingText="Đang gỡ…" onClick={() => void guiGo()}>
              Gỡ liên kết
            </Button>
          </div>
          {loi !== null ? <InlineAlert tone="danger">{loi}</InlineAlert> : null}
        </div>
      )}
    </SectionCard>
  );
}

export default function ProfilePage() {
  const router = useRouter();
  const { me, reload: reloadMe } = useShellSession();
  const [sdt, setSdt] = useState("");
  const [danhXung, setDanhXung] = useState<DanhXung | null>(null);
  const daTaiSdt = useRef(false);
  const [dangLuu, setDangLuu] = useState(false);
  const [ketQua, setKetQua] = useState<{ tone: "ok" | "loi"; text: string } | null>(null);
  // Giới thiệu ngắn: chỉ người có quyền đọc Tài liệu mới có ô (API cùng cổng). `gioiThieuGoc` là câu đã lưu trên server (từ `GET /v1/me`);
  // chỉ gửi `PATCH /v1/me/gioi-thieu` khi chữ trong ô khác nó, và ô trống ⇒ gửi `null` để câu cũ mất thật.
  const coGioiThieu = me?.co_quyen_thu_vien === true;
  const [gioiThieu, setGioiThieu] = useState("");
  const [gioiThieuGoc, setGioiThieuGoc] = useState<string | null>(null);
  const [loiGioiThieu, setLoiGioiThieu] = useState<string | null>(null);

  useEffect(() => {
    if (me !== null && !daTaiSdt.current) {
      setSdt(me.sdt ?? "");
      setDanhXung(me.danh_xung ?? null);
      setGioiThieuGoc(me.gioi_thieu_ngan ?? null);
      setGioiThieu(me.gioi_thieu_ngan ?? "");
      daTaiSdt.current = true;
    }
  }, [me]);

  const soKyTuGioiThieu = demKyTu(gioiThieu.trim());
  const quaTranGioiThieu = soKyTuGioiThieu > GIOI_THIEU_TOI_DA;

  async function luuHoSo(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (dangLuu) return;
    if (quaTranGioiThieu) return;

    setDangLuu(true);
    setKetQua(null);
    setLoiGioiThieu(null);
    try {
      const saved = await updateMyProfile(sdt.trim() === "" ? null : sdt.trim(), danhXung);
      setSdt(saved.sdt ?? "");
      setDanhXung(saved.danh_xung ?? null);
      if (coGioiThieu && gioiThieu.trim() !== (gioiThieuGoc ?? "")) {
        try {
          const luu = await capNhatGioiThieu(gioiThieu);
          setGioiThieuGoc(luu);
          setGioiThieu(luu ?? "");
        } catch (err) {
          if (err instanceof ApiError && err.kind === "unauthorized") {
            router.replace("/dang-nhap");
            return;
          }
          setLoiGioiThieu("Chưa lưu được giới thiệu ngắn. Anh/chị thử lại.");
          reloadMe();
          return;
        }
      }
      setKetQua({ tone: "ok", text: "Đã lưu hồ sơ." });
      reloadMe();
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      if (err instanceof ApiError && err.code === "SDT_TAKEN") {
        setKetQua({ tone: "loi", text: SDT_TAKEN_MESSAGE });
        return;
      }
      setKetQua({ tone: "loi", text: "Lỗi từ hệ thống, chưa lưu được — thử lại." });
    } finally {
      setDangLuu(false);
    }
  }

  if (me === null) return <MeFailed />;

  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      <PageHeader title="Hồ sơ" />

      <SectionCard title="Thông tin cá nhân">
        <dl className="kieu-body-admin space-y-3">
          <div>
            <dt className="text-muted-foreground">Họ tên</dt>
            <dd className="kieu-than mt-0.5 text-foreground">{me.ho_ten ?? "Chưa cập nhật"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Email</dt>
            <dd className="kieu-than mt-0.5 text-foreground">{me.email}</dd>
          </div>
        </dl>

        <form onSubmit={(e) => void luuHoSo(e)} className="mt-5 flex flex-col gap-4">
          <Input
            id="ho-so-sdt"
            type="tel"
            label="Số điện thoại"
            value={sdt}
            placeholder="VD: 0912 345 678"
            hint="Dùng để liên kết Zalo với tài khoản học (xem thẻ Zalo)."
            onChange={(e) => setSdt(e.target.value)}
            disabled={dangLuu}
            controlClassName="sm:max-w-[20rem]"
          />
          <fieldset className="flex flex-col gap-1.5" disabled={dangLuu}>
            <legend className="kieu-than mb-1.5 font-medium text-foreground">Danh xưng (để trợ lý gọi đúng)</legend>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["anh", "Anh"],
                  ["chi", "Chị"],
                  [null, "Chưa chọn"],
                ] as const
              ).map(([value, label]) => (
                // Radio thật (bàn phím, trình đọc màn hình) ẩn đi; nhãn là ô bấm. Ô đang chọn đổi nền, viền và chữ
                // (không chỉ đổi màu chữ), theo `danhXung` chứ không theo `:checked` để màu không phụ thuộc trình duyệt.
                <label key={label} className="cursor-pointer">
                  <input
                    type="radio"
                    name="danh-xung"
                    checked={danhXung === value}
                    onChange={() => setDanhXung(value)}
                    className="peer sr-only"
                  />
                  <span
                    className={cn(
                      "kieu-than-strong flex min-h-11 items-center justify-center whitespace-nowrap rounded-[var(--radius)] border px-1 peer-focus-visible:ring-2 peer-focus-visible:ring-ring",
                      // Đang lưu (`fieldset` tắt): nền + chữ tắt; ô đang chọn giữ viền primary để vẫn thấy ô nào được chọn.
                      dangLuu
                        ? cn("bg-surface-disabled text-text-on-disabled", danhXung === value ? "border-primary" : "border-border-disabled")
                        : danhXung === value
                          ? "border-primary bg-primary-fill text-primary"
                          : "border-input bg-card text-foreground",
                    )}
                  >
                    {label}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {coGioiThieu ? (
            <Textarea
              id="ho-so-gioi-thieu"
              label="Giới thiệu ngắn (không bắt buộc)"
              value={gioiThieu}
              placeholder="Chủ quán cà phê nhỏ ở Đà Lạt, đang chuẩn hoá quy trình bàn giao ca."
              hint={soKyTuGioiThieu >= GIOI_THIEU_BAT_DAU_DEM ? `Hiện trên trang tác giả ở mục Tài liệu. ${soCoDauCham(soKyTuGioiThieu)}/${GIOI_THIEU_TOI_DA} ký tự.` : `Hiện trên trang tác giả ở mục Tài liệu. Tối đa ${GIOI_THIEU_TOI_DA} ký tự.`}
              error={quaTranGioiThieu ? `${soCoDauCham(soKyTuGioiThieu)}/${GIOI_THIEU_TOI_DA} ký tự. Bớt ${soCoDauCham(soKyTuGioiThieu - GIOI_THIEU_TOI_DA)} ký tự rồi lưu.` : loiGioiThieu}
              onChange={(e) => {
                setLoiGioiThieu(null);
                setGioiThieu(e.target.value);
              }}
              disabled={dangLuu}
            />
          ) : null}
          <div className="flex flex-col gap-2">
            {/* Từ sm nút ôm chữ như các form khác (`w-full sm:w-auto`), không kéo hết bề ngang thẻ. */}
            <Button type="submit" size="lg" className="sm:w-auto sm:self-start" loading={dangLuu} loadingText="Đang lưu…">
              Lưu hồ sơ
            </Button>
            {ketQua !== null ? <InlineAlert tone={ketQua.tone === "ok" ? "success" : "danger"}>{ketQua.text}</InlineAlert> : null}
          </div>
        </form>
      </SectionCard>

      <ZaloSection />
    </ReadyMain>
  );
}
