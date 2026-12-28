"use client";

import { useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, setCohortZaloGroupInviteUrl } from "@/lib/api";

export function ZaloGroupInviteForm({ cohortId, initialUrl, reload }: { cohortId: string; initialUrl: string | null; reload: () => void }) {
  const [value, setValue] = useState(initialUrl ?? "");
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      await setCohortZaloGroupInviteUrl(cohortId, value.trim() === "" ? null : value.trim());
      setMessage({ tone: "success", text: "Đã lưu link mời nhóm Zalo." });
      reload();
    } catch (error) {
      setMessage({
        tone: "danger",
        text:
          error instanceof ApiError && error.status === 422
            ? "Link mời phải bắt đầu bằng https://zalo.me/g/."
            : error instanceof ApiError && error.code === "COHORT_MISSING_ZALO_GROUP"
              ? "Lớp đang nhận ghi danh nên không xoá được link nhóm Zalo. Chỉ có thể thay bằng link mới."
              : "Chưa lưu được link mời. Hãy thử lại.",
      });
    } finally {
      setSaving(false);
    }
  }

  return <section className="mt-4 flex flex-col gap-3 rounded-lg border border-border p-3">
    <Input
      id="zalo-group-invite-url"
      label="Link mời nhóm Zalo"
      hint="Link này được gửi trong email vào học. Lớp phải có link nhóm mới mở ghi danh được."
      value={value}
      onChange={(event) => setValue(event.target.value)}
      inputMode="url"
    />
    <div>
      <Button type="button" onClick={save} loading={saving} loadingText="Đang lưu…">Lưu link</Button>
    </div>
    {message === null ? null : <InlineAlert tone={message.tone}>{message.text}</InlineAlert>}
  </section>;
}
