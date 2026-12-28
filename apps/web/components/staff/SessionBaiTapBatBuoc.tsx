"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { InlineAlert } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/choice";
import { ApiError, setSessionBaiTapBatBuoc } from "@/lib/api";
import type { StaffCohortSession } from "@/lib/schemas";

/**
 * Ô "Bài tập buổi này bắt buộc để cấp chứng nhận" của một buổi
 * (`PATCH /v1/cohort-sessions/:id/bai-tap-bat-buoc`). Chỉ hiện khi bài học của buổi có bài tập.
 * Không tự lật trạng thái ở client: lưu xong gọi `reload()` để R-39 nói giá trị thật.
 */
export function SessionBaiTapBatBuoc({
  session,
  reload,
}: {
  session: StaffCohortSession;
  reload: () => void;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "loi"; text: string } | null>(null);

  if (!session.co_bai_tap) return null;

  async function change(next: boolean) {
    if (saving) return;
    setSaving(true);
    setMessage(null);
    try {
      await setSessionBaiTapBatBuoc(session.id, next);
      setMessage({
        tone: "ok",
        text: next ? "Bài tập buổi này đã được tính vào chứng nhận." : "Bài tập buổi này không còn bắt buộc.",
      });
      reload();
    } catch (error) {
      if (error instanceof ApiError && error.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      if (error instanceof ApiError && error.kind === "forbidden") {
        setMessage({ tone: "loi", text: "Tài khoản này không có quyền đổi cài đặt của buổi học." });
        return;
      }
      setMessage({ tone: "loi", text: "Chưa lưu được. Hãy thử lại." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <Checkbox
        id={`bai-tap-bat-buoc-${session.id}`}
        label="Bài tập buổi này bắt buộc để cấp chứng nhận"
        checked={session.bai_tap_bat_buoc}
        disabled={saving}
        onChange={(event) => void change(event.target.checked)}
      />
      {message === null ? null : (
        <InlineAlert tone={message.tone === "ok" ? "success" : "danger"} className="mt-2">
          {message.text}
        </InlineAlert>
      )}
    </div>
  );
}
