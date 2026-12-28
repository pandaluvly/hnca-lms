"use client";

import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { MapPin, Trash2 } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, setStaffSessionLocation } from "@/lib/api";
import { STAFF_LOCATION_FORBIDDEN, STAFF_LOCATION_GENERIC_ERROR, staffLocationErrorMessage } from "@/lib/messages";
import type { StaffCohortSession } from "@/lib/schemas";

/**
 * Ô sửa địa điểm buổi offline/hybrid trên màn staff (DR D16, Plan F Task 5) — hiện trên CẢ HAI màn
 * (`/giang-vien` và `/quan-tri`), cùng luật quyền D4/`SessionRecordingForm`: AA/SA sửa được mọi
 * lớp; trainer/mentor CHỈ lớp mình được gán (`trainer_assignments`).
 *
 * Remediation F-INT-REM2 (Control đo Chrome + integration test R-39) — R-39
 * (`StaffCohortSessionResponseDto`) NAY mang field `location` (cùng hình `cohortSessionLocationSchema`
 * với R-03/R-40). Ba ô nhập PREFILL từ `session.location` lúc mount — trước bản này ô nhập LUÔN rỗng
 * dù buổi đã có địa điểm, vì R-39 chưa từng trả field này (không có gì để đọc lại).
 *
 * ⚠️ VẪN KHÔNG có prop `reload`, KHÁC `SessionRecordingForm` — giữ NGUYÊN quyết định "state cục bộ
 * là nguồn hiển thị" sau khi lưu/xoá (không gọi lại R-39 mỗi lần lưu): `StaffSessionsScreen` tải lại
 * R-39 định kỳ và prop `session` sẽ tự mang giá trị mới ở lượt tải sau, nhưng state cục bộ CHỈ đọc
 * prop này ở LẦN MOUNT ĐẦU (không đồng bộ lại theo mỗi lần prop đổi) — cùng lý do docstring cũ: đang
 * gõ dở mà bị ghi đè bởi một lượt tải nền là mất chữ đang gõ. `daCoDiaDiem` (nguồn bật/tắt "Xoá địa
 * điểm") cập nhật NGAY sau lưu/xoá thành công, không chờ tải lại.
 *
 * State cục bộ (ba ô nhập + `ketQua` + `daCoDiaDiem`) sống sót qua mọi lần `StaffSessionsScreen` tải
 * lại danh sách (bài học S-06, cùng lý do `SessionRecordingForm`): component này không nằm sau bất kỳ
 * điều kiện nào đổi theo dữ liệu server trả về, nên không bao giờ bị gỡ khỏi cây rồi dựng lại từ đầu.
 */
export function SessionLocationForm({ session }: { session: StaffCohortSession }) {
  const router = useRouter();
  const [name, setName] = useState(session.location?.name ?? "");
  const [address, setAddress] = useState(session.location?.address ?? "");
  const [mapUrl, setMapUrl] = useState(session.location?.map_url ?? "");
  // Nguồn bật/tắt nút "Xoá địa điểm" (F-INT-REM2) — KHÔNG suy trực tiếp từ `name.trim() !== ""` vì đó
  // là NỘI DUNG Ô NHẬP (có thể đang gõ dở một địa điểm MỚI cho buổi vốn chưa có gì) — phải là "buổi
  // NÀY hiện có địa điểm đã lưu hay không".
  const [daCoDiaDiem, setDaCoDiaDiem] = useState(session.location !== null);
  const [dangGui, setDangGui] = useState(false);
  const [ketQua, setKetQua] = useState<{ tone: "ok" | "loi"; text: string } | null>(null);
  const lyDoTatId = useId();
  const thieuTen = name.trim() === "";
  const thieuDiaChi = address.trim() === "";
  const lyDoTat = thieuTen && thieuDiaChi
    ? "Nhập tên nơi học và địa chỉ để lưu."
    : thieuTen
      ? "Nhập tên nơi học để lưu."
      : thieuDiaChi
        ? "Nhập địa chỉ để lưu."
        : null;

  function xuLyLoi(err: unknown): void {
    // §5.2 mục 1 / §6.3 — 401 THẮNG MỌI NHÁNH KHÁC, kể cả ở lệnh ghi (cùng `ReleaseSessionButton`/
    // `SessionRecordingForm`).
    if (err instanceof ApiError && err.kind === "unauthorized") {
      router.replace("/dang-nhap");
      return;
    }
    if (err instanceof ApiError && err.kind === "forbidden") {
      // §6.2 — không có nút Thử lại riêng: cùng tài khoản bấm lại vẫn 403. Nút Lưu/Xoá vẫn đứng
      // đó (khác `ForbiddenState` toàn màn) vì phần còn lại của màn staff vẫn dùng được.
      setKetQua({ tone: "loi", text: STAFF_LOCATION_FORBIDDEN });
      return;
    }
    if (err instanceof ApiError) {
      setKetQua({ tone: "loi", text: staffLocationErrorMessage(err.code) });
      return;
    }
    setKetQua({ tone: "loi", text: STAFF_LOCATION_GENERIC_ERROR });
  }

  async function guiDiaDiem(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Khoá NGAY trước `await` — cùng luật `ReleaseSessionButton`/`SessionRecordingForm` (S-09):
    // hai lời gọi song song làm người sửa không đọc được kết quả nào là thật.
    if (dangGui || name.trim() === "" || address.trim() === "") return;
    setDangGui(true);
    setKetQua(null);
    try {
      await setStaffSessionLocation(session.id, {
        name: name.trim(),
        address: address.trim(),
        map_url: mapUrl.trim() === "" ? null : mapUrl.trim(),
      });
      // F-INT-REM2 — lưu thành công ⇒ buổi NAY chắc chắn có địa điểm, bật nút "Xoá địa điểm".
      setDaCoDiaDiem(true);
      setKetQua({ tone: "ok", text: "Đã lưu địa điểm." });
    } catch (err) {
      xuLyLoi(err);
    } finally {
      setDangGui(false);
    }
  }

  async function xoaDiaDiem() {
    // F-INT-REM2 — không có gì để xoá (Xoá địa điểm lẽ ra đã bị khoá ở nút, chặn lại đây phòng gọi
    // trực tiếp/đua race).
    if (dangGui || !daCoDiaDiem) return;
    setDangGui(true);
    setKetQua(null);
    try {
      // Cả ba field `null` = "clear" (`normalizeSessionLocationInput`) — buổi trở lại thuần online.
      await setStaffSessionLocation(session.id, { name: null, address: null, map_url: null });
      setName("");
      setAddress("");
      setMapUrl("");
      setDaCoDiaDiem(false);
      setKetQua({ tone: "ok", text: "Đã xoá địa điểm — buổi trở lại thuần online." });
    } catch (err) {
      xuLyLoi(err);
    } finally {
      setDangGui(false);
    }
  }

  return (
    <div>
      <p className="flex items-center gap-1.5 kieu-caption font-medium text-muted-foreground">
        <MapPin aria-hidden="true" className="size-3.5" />
        Địa điểm buổi (offline/hybrid)
      </p>
      <form onSubmit={(e) => void guiDiaDiem(e)} className="mt-1.5 flex flex-col gap-2">
        <Input
          type="text"
          label="Tên nơi học"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Tên nơi học (vd: Phòng 301, Toà A)"
          disabled={dangGui}
        />
        <Input
          type="text"
          label="Địa chỉ"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Địa chỉ"
          disabled={dangGui}
        />
        <Input
          type="url"
          label="Link bản đồ"
          value={mapUrl}
          onChange={(e) => setMapUrl(e.target.value)}
          placeholder="https://maps.google.com/... (tuỳ chọn)"
          disabled={dangGui}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            loading={dangGui}
            loadingText="Đang lưu…"
            aria-disabled={lyDoTat !== null ? "true" : undefined}
            aria-describedby={lyDoTat !== null ? lyDoTatId : undefined}
          >
            Lưu địa điểm
          </Button>
          {/* Chỉ hiện khi buổi đang CÓ địa điểm đã lưu: buổi chưa có gì thì không có gì để xoá. */}
          {daCoDiaDiem ? (
            <Button type="button" size="sm" variant="ghost" disabled={dangGui} onClick={() => void xoaDiaDiem()}>
              <Trash2 aria-hidden="true" className="size-3.5" />
              Xoá địa điểm
            </Button>
          ) : null}
        </div>
        {lyDoTat !== null ? <p id={lyDoTatId} className="kieu-body-admin text-muted-foreground">{lyDoTat}</p> : null}
      </form>
      {ketQua !== null ? (
        <InlineAlert tone={ketQua.tone === "ok" ? "success" : "danger"} className="mt-2">
          {ketQua.text}
        </InlineAlert>
      ) : null}
    </div>
  );
}
