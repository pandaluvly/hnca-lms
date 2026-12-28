"use client";

import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ListVideo } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, createVideoChapter, getStaffVideoChapters, updateVideoChapter } from "@/lib/api";
import type { StaffVideoChapter } from "@/lib/schemas";
import { useAsync } from "@/lib/use-async";
import { parseMocThoiGian } from "@/lib/video-chapters";
import { formatCueTime } from "@/lib/vtt";

/**
 * Chương của bản ghi buổi (T12, phần staff nhập tay). Mốc giây tính từ đầu phần 1 của ghi hình; chương thêm vào hiện
 * ngay cho học viên dưới trình phát. Không xoá chương: "Ẩn" gỡ chương khỏi trình phát, "Hiện lại" đưa về.
 *
 * Các hàm gọi API tiêm được để spec không đi qua mạng.
 */
export function SessionVideoChaptersForm({
  sessionId,
  fetchChapters = getStaffVideoChapters,
  createChapter = createVideoChapter,
  updateChapter = updateVideoChapter,
}: {
  readonly sessionId: number;
  readonly fetchChapters?: (sessionId: number) => Promise<StaffVideoChapter[]>;
  readonly createChapter?: (sessionId: number, startSec: number, title: string) => Promise<StaffVideoChapter>;
  readonly updateChapter?: (sessionId: number, chapterId: string, patch: { visible: boolean }) => Promise<StaffVideoChapter>;
}) {
  const router = useRouter();
  const state = useAsync(`staff-video-chapters:${sessionId}`, () => fetchChapters(sessionId));
  const [moc, setMoc] = useState("");
  const [ten, setTen] = useState("Vào bài");
  const [dangGui, setDangGui] = useState(false);
  const [ketQua, setKetQua] = useState<{ tone: "ok" | "loi"; text: string } | null>(null);
  const lyDoTatId = useId();
  const chuaCoMoc = moc.trim() === "";

  function baoLoi(err: unknown): void {
    if (err instanceof ApiError && err.kind === "unauthorized") {
      router.replace("/dang-nhap");
      return;
    }
    if (err instanceof ApiError && err.code === "CHAPTER_START_TAKEN") {
      setKetQua({ tone: "loi", text: "Buổi này đã có chương ở đúng mốc đó." });
      return;
    }
    if (err instanceof ApiError && err.kind === "forbidden") {
      setKetQua({ tone: "loi", text: "Tài khoản này không có quyền sửa chương của buổi này." });
      return;
    }
    setKetQua({ tone: "loi", text: "Lỗi từ hệ thống, chưa lưu được — thử lại." });
  }

  async function themChuong(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (dangGui) return;
    const giay = parseMocThoiGian(moc);
    if (giay === null) {
      setKetQua({ tone: "loi", text: "Mốc phải có dạng phút:giây (24:00) hoặc giờ:phút:giây (1:05:30)." });
      return;
    }
    if (ten.trim() === "") {
      setKetQua({ tone: "loi", text: "Chương cần có tên." });
      return;
    }
    setDangGui(true);
    setKetQua(null);
    try {
      await createChapter(sessionId, giay, ten.trim());
      setKetQua({ tone: "ok", text: `Đã thêm chương ${formatCueTime(giay)}.` });
      setMoc("");
      setTen("");
      state.reload();
    } catch (err) {
      baoLoi(err);
    } finally {
      setDangGui(false);
    }
  }

  async function doiHien(chuong: StaffVideoChapter) {
    if (dangGui) return;
    setDangGui(true);
    setKetQua(null);
    try {
      await updateChapter(sessionId, chuong.id, { visible: !chuong.visible });
      state.reload();
    } catch (err) {
      baoLoi(err);
    } finally {
      setDangGui(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="flex items-center gap-1.5 kieu-caption font-medium text-muted-foreground">
        <ListVideo aria-hidden="true" className="size-3.5" />
        Chương của ghi hình — mốc tính từ đầu video (phần 1)
      </span>
      {state.status === "loading" ? (
        <p className="kieu-body-admin text-muted-foreground">Đang tải chương…</p>
      ) : state.status === "error" ? (
        <p className="kieu-body-admin text-muted-foreground">
          {state.forbidden ? "Tài khoản này không xem được chương của buổi này." : "Chưa tải được chương — tải lại trang để thử lại."}
        </p>
      ) : state.data.length === 0 ? (
        <p className="kieu-body-admin text-muted-foreground">Chưa có chương nào.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {state.data.map((chuong) => (
            <li key={chuong.id} className="flex flex-wrap items-center gap-2 kieu-body-admin">
              <span className="tabular-nums text-muted-foreground">{formatCueTime(chuong.start_sec)}</span>
              <span className={chuong.visible ? "text-foreground" : "text-muted-foreground line-through"}>{chuong.title}</span>
              {chuong.visible ? null : <span className="kieu-caption text-muted-foreground">(đang ẩn)</span>}
              <Button type="button" size="sm" variant="secondary" disabled={dangGui} onClick={() => void doiHien(chuong)}>
                {chuong.visible ? "Ẩn" : "Hiện lại"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => void themChuong(e)} className="flex flex-wrap items-end gap-2">
        <Input
          label="Mốc của chương"
          value={moc}
          onChange={(e) => setMoc(e.target.value)}
          placeholder="24:00"
          inputMode="numeric"
          disabled={dangGui}
          className="w-36 shrink-0"
          controlClassName="tabular-nums"
        />
        <Input
          label="Tên chương"
          value={ten}
          onChange={(e) => setTen(e.target.value)}
          maxLength={200}
          placeholder="Vào bài"
          disabled={dangGui}
          className="min-w-0 flex-1 basis-48"
        />
        <Button
          type="submit"
          size="sm"
          loading={dangGui}
          loadingText="Đang lưu…"
          aria-disabled={chuaCoMoc ? "true" : undefined}
          aria-describedby={chuaCoMoc ? lyDoTatId : undefined}
        >
          Thêm chương
        </Button>
      </form>
      {chuaCoMoc ? <p id={lyDoTatId} className="kieu-body-admin text-muted-foreground">Nhập mốc thời gian để thêm chương.</p> : null}
      {ketQua !== null ? (
        <InlineAlert tone={ketQua.tone === "ok" ? "success" : "danger"}>{ketQua.text}</InlineAlert>
      ) : null}
    </div>
  );
}
