"use client";

import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { PlayCircle } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, setSessionRecording } from "@/lib/api";
import type { StaffCohortSession } from "@/lib/schemas";

/**
 * Ô dán link recording cho buổi ĐÃ KẾT THÚC (DR D4, Plan B Task 2) — hiện trên CẢ HAI màn staff
 * (`/giang-vien` và `/quan-tri`, không chỉ admin: D4 cho phép `trainer`/`mentor` được gán vào
 * cohort dán được). `StaffSessionsScreen` chỉ dựng component này khi `now >= end_time`; component
 * này KHÔNG tự kiểm giờ — cùng nguyên tắc `lib/jit-engine.ts` (S-4: hàm không tự đọc đồng hồ), gate
 * "đã kết thúc chưa" nằm ở nơi có `now` (`StaffSessionsScreen`), không lặp lại ở đây.
 *
 * ⚠️ KHÔNG cần khuôn "hoist kết quả lên màn hình" như `ReleaseSessionButton` (bài học S-06) — lý do
 * NGƯỢC hẳn: `ReleaseSessionButton` bị gỡ khỏi cây khi `is_released` chuyển `false → true`, nên
 * state cục bộ chết theo. Ở đây gate hiển thị (`now >= end_time`) chỉ tăng theo thời gian và
 * KHÔNG BAO GIỜ quay lại `false` — component không bao giờ bị gỡ chỉ vì vừa dán recording thành
 * công, nên state cục bộ (`ketQua`) sống sót qua `reload()` một cách tự nhiên.
 */
export function SessionRecordingForm({
  session,
  reload,
}: {
  session: StaffCohortSession;
  reload: () => void;
}) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [dangGui, setDangGui] = useState(false);
  const [ketQua, setKetQua] = useState<{ tone: "ok" | "loi"; text: string } | null>(null);
  const lyDoTatId = useId();

  async function guiRecording(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Khoá NGAY trước `await`, cùng luật `ReleaseSessionButton` (S-09) — hai lời gọi song song
    // làm người dán không đọc được kết quả nào là thật.
    if (dangGui || url.trim() === "") return;
    setDangGui(true);
    setKetQua(null);
    try {
      await setSessionRecording(session.id, url.trim());
      setKetQua({ tone: "ok", text: "Đã lưu link recording." });
      setUrl("");
      // Cùng luật D4/§5.3 bước 3: KHÔNG tự lật `meeting_recording_id` ở client — tải lại R-39 để
      // server nói recording đã lưu, và để ô hiện đúng trạng thái "đã có" ở lượt sau.
      reload();
    } catch (err) {
      // §5.2 mục 1 / §6.3 — 401 THẮNG MỌI NHÁNH KHÁC, kể cả ở lệnh ghi (cùng `ReleaseSessionButton`).
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      // 409 SESSION_NOT_ENDED — Focused verification Task 2: "Staff: 409 hiện đúng lời". Đây KHÔNG
      // phải lỗi hệ thống: gate hiển thị lẽ ra đã chặn (`now >= end_time`), nhưng đồng hồ máy khách
      // và `end_time` server có thể lệch vài giây quanh đúng mốc — nói đúng lý do, không nói "lỗi hệ thống".
      if (err instanceof ApiError && err.code === "SESSION_NOT_ENDED") {
        setKetQua({ tone: "loi", text: "Buổi này chưa kết thúc — chưa dán được recording." });
        return;
      }
      // 400 UNSUPPORTED_RECORDING_URL — DR D3/A-1: chỉ nhận link YouTube.
      if (err instanceof ApiError && err.code === "UNSUPPORTED_RECORDING_URL") {
        setKetQua({ tone: "loi", text: "Link này không phải link YouTube hợp lệ." });
        return;
      }
      if (err instanceof ApiError && err.kind === "forbidden") {
        // §6.2 — KHÔNG có nút thử lại: cùng tài khoản bấm lại vẫn 403.
        setKetQua({ tone: "loi", text: "Tài khoản này không có quyền dán recording cho buổi này." });
        return;
      }
      setKetQua({ tone: "loi", text: "Lỗi từ hệ thống, chưa lưu được — thử lại." });
    } finally {
      setDangGui(false);
    }
  }

  const daCoLinkYoutube = session.meeting_recording_id !== null;
  const chuaCoLink = url.trim() === "";

  return (
    <div>
      <form onSubmit={(e) => void guiRecording(e)} className="flex flex-col gap-2">
        <Input
          type="url"
          required
          label={
            <span className="flex items-center gap-1.5">
              <PlayCircle aria-hidden="true" className="size-4" />
              {daCoLinkYoutube ? "Đã có link YouTube — dán link khác để thay" : "Link YouTube (dùng khi không có bản ghi Zoom)"}
            </span>
          }
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://youtu.be/..."
          disabled={dangGui}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            loading={dangGui}
            loadingText="Đang lưu…"
            aria-disabled={chuaCoLink ? "true" : undefined}
            aria-describedby={chuaCoLink ? lyDoTatId : undefined}
          >
            Lưu
          </Button>
        </div>
        {chuaCoLink ? <p id={lyDoTatId} className="kieu-body-admin text-muted-foreground">Dán link YouTube để lưu.</p> : null}
      </form>
      {ketQua !== null ? (
        <InlineAlert tone={ketQua.tone === "ok" ? "success" : "danger"} className="mt-2">
          {ketQua.text}
        </InlineAlert>
      ) : null}
    </div>
  );
}
