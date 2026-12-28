"use client";

import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, setSessionAssignmentDeadline } from "@/lib/api";
import type { StaffCohortSession } from "@/lib/schemas";

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** ISO (UTC) ⇒ giá trị ô `datetime-local` theo giờ VN, dạng `YYYY-MM-DDTHH:mm`. */
export function isoToVnLocalInput(iso: string | null): string {
  if (iso === null) return "";
  return new Date(new Date(iso).getTime() + VN_OFFSET_MS).toISOString().slice(0, 16);
}

/** Giá trị ô `datetime-local` (giờ VN) ⇒ ISO-8601 kèm offset `+07:00`. */
export function vnLocalInputToIso(value: string): string {
  return `${value}:00+07:00`;
}

/**
 * Ô sửa/xoá hạn nộp của một buổi ở trang buổi staff (quản trị và giảng viên)
 * (`PATCH /v1/cohort-sessions/:id/assignment-deadline`). Nhập và hiển thị theo giờ VN.
 */
export function SessionDeadlineForm({
  session,
  reload,
}: {
  session: StaffCohortSession;
  reload: () => void;
}) {
  const router = useRouter();
  const [value, setValue] = useState(isoToVnLocalInput(session.assignment_deadline));
  const [saving, setSaving] = useState(false);
  const lyDoTatId = useId();
  const [message, setMessage] = useState<{ tone: "ok" | "loi"; text: string } | null>(null);

  async function send(deadline: string | null) {
    if (saving) return;
    setSaving(true);
    setMessage(null);
    try {
      await setSessionAssignmentDeadline(session.id, deadline);
      setMessage({ tone: "ok", text: deadline === null ? "Đã xoá hạn nộp." : "Đã lưu hạn nộp." });
      if (deadline === null) setValue("");
      reload();
    } catch (error) {
      if (error instanceof ApiError && error.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      if (error instanceof ApiError && error.code === "DEADLINE_BEFORE_SESSION") {
        setMessage({ tone: "loi", text: "Hạn nộp không được trước giờ bắt đầu buổi học." });
        return;
      }
      if (error instanceof ApiError && error.kind === "forbidden") {
        setMessage({ tone: "loi", text: "Tài khoản này không có quyền sửa hạn nộp." });
        return;
      }
      setMessage({ tone: "loi", text: "Chưa lưu được hạn nộp. Hãy thử lại." });
    } finally {
      setSaving(false);
    }
  }

  const chuaChonHan = value === "";

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (value === "") return;
    void send(vnLocalInputToIso(value));
  }

  return (
    <div>
      <form onSubmit={save} className="flex flex-col gap-2">
        <Input
          id={`han-nop-${session.id}`}
          type="datetime-local"
          label="Hạn nộp (giờ Việt Nam)"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          disabled={saving}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            loading={saving}
            loadingText="Đang lưu…"
            aria-disabled={chuaChonHan ? "true" : undefined}
            aria-describedby={chuaChonHan ? lyDoTatId : undefined}
          >
            Lưu
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={saving || session.assignment_deadline === null}
            onClick={() => void send(null)}
          >
            Xoá hạn
          </Button>
        </div>
        {chuaChonHan ? <p id={lyDoTatId} className="kieu-body-admin text-muted-foreground">Chọn ngày giờ hạn nộp để lưu.</p> : null}
      </form>
      {message === null ? null : (
        <InlineAlert tone={message.tone === "ok" ? "success" : "danger"} className="mt-2">
          {message.text}
        </InlineAlert>
      )}
    </div>
  );
}
