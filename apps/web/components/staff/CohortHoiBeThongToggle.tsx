"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { InlineAlert } from "@/components/ui/alert";
import { Switch } from "@/components/ui/switch";
import { ApiError, setCohortHoiBeThong } from "@/lib/api";

/**
 * Công tắc "Cho phép học viên hỏi Bé Thông" của một lớp (`PATCH /v1/cohorts/:id/hoi-be-thong`).
 * Không tự lật trạng thái ở client: lưu xong gọi `reload()` để R-16 nói giá trị thật.
 */
export function CohortHoiBeThongToggle({
  cohortId,
  value,
  reload,
}: {
  cohortId: string;
  value: boolean;
  reload: () => void;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "loi"; text: string } | null>(null);

  async function toggle() {
    if (saving) return;
    setSaving(true);
    setMessage(null);
    const next = !value;
    try {
      await setCohortHoiBeThong(cohortId, next);
      setMessage({ tone: "ok", text: next ? "Đã bật hỏi Bé Thông cho lớp này." : "Đã tắt hỏi Bé Thông cho lớp này." });
      reload();
    } catch (error) {
      if (error instanceof ApiError && error.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      if (error instanceof ApiError && error.kind === "forbidden") {
        setMessage({ tone: "loi", text: "Tài khoản này không có quyền đổi cài đặt của lớp." });
        return;
      }
      setMessage({ tone: "loi", text: "Chưa lưu được. Hãy thử lại." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-4 rounded-lg border border-border p-3">
      <Switch
        id="cho-phep-hoi-be-thong"
        label="Cho phép học viên hỏi Bé Thông"
        hint="Tắt thì học viên vẫn liên kết Zalo và vẫn nhận nhắc lịch."
        checked={value}
        busy={saving}
        onCheckedChange={() => void toggle()}
      />
      {message === null ? null : (
        <InlineAlert tone={message.tone === "ok" ? "success" : "danger"} className="mt-2">
          {message.text}
        </InlineAlert>
      )}
    </section>
  );
}
