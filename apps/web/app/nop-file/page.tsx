"use client";

/**
 * `/nop-file?t=<token>` — trang tải file bài làm cho học viên đang dùng trợ lý AI qua MCP
 * (`.ai/DR-programs-va-mcp.md` D3b). Tool `create_submission_upload_link` cấp link này: dùng một
 * lần, hết hạn sau 30 phút, chỉ khớp tài khoản đã xin link.
 *
 * Luồng: đọc `t` từ URL sau mount ⇒ `POST /v1/me/upload-links/inspect` (bài, lớp) ⇒ học viên chọn
 * file ⇒ `POST /v1/me/upload-links/upload-intents` (vé upload, đổi link) ⇒ PUT file thẳng lên R2 bằng
 * URL đã ký (`putFileToR2`). Trang KHÔNG nộp bài: học viên quay lại trợ lý, trợ lý thấy file qua
 * `my_pending_uploads` và nộp bằng `submit_assignment` sau khi học viên xác nhận.
 *
 * Chưa đăng nhập (`401`) ⇒ sang `/dang-nhap?next=` mang nguyên URL này để quay lại đúng chỗ. Token
 * chỉ sống trong bộ nhớ component, gửi trong BODY (không trên URL của API).
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
import { z } from "zod";
import { Logo } from "@/components/brand/Logo";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState, SuccessState } from "@/components/ui/states";
import { submitAssignmentErrorMessage } from "@/lib/messages";
import { ALLOWED_UPLOAD_MIME_TYPES, MAX_UPLOAD_SIZE_BYTES, putFileToR2, resolveUploadMime, UPLOAD_FILE_ACCEPT } from "@/lib/submit-flow";

const MISSING_TOKEN = "Link tải file thiếu mã — hãy mở lại đúng link trợ lý AI vừa gửi.";
const LINK_UNUSABLE =
  "Link tải file không còn dùng được — có thể đã hết hạn, đã dùng rồi, hoặc thuộc một tài khoản khác. Hãy nhờ trợ lý AI tạo link mới.";
const NOT_STUDENT = "Tài khoản này không phải tài khoản học viên — hãy đăng nhập đúng tài khoản đã xin link.";
const GENERIC_ERROR = "Lỗi từ hệ thống, chưa tải được — thử lại.";
/** Tiêu đề thẻ lỗi nói đúng loại lỗi; lỗi hệ thống giữ tiêu đề mặc định của `ErrorState`. */
const MISSING_TOKEN_TITLE = "Link thiếu mã";
const LINK_UNUSABLE_TITLE = "Link không còn dùng được";
const NOT_STUDENT_TITLE = "Sai tài khoản";
const PUT_FAILED = "Tải file lên kho lưu trữ không thành công — thử lại.";
const WRONG_TYPE = "Định dạng file này chưa được hỗ trợ — chọn PDF, ZIP, JSON, DOCX hoặc ảnh PNG, JPG, WebP, HEIC.";
const TOO_BIG = "File vượt quá 25 MB — chọn file nhỏ hơn.";

const inspectSchema = z.object({
  success: z.literal(true),
  data: z.object({
    assignment: z.object({ id: z.string(), title: z.string() }),
    cohort: z.object({ id: z.string(), code: z.string(), title: z.string() }),
    expires_at: z.string(),
  }),
});
type LinkInfo = z.infer<typeof inspectSchema>["data"];

const intentSchema = z.object({
  success: z.literal(true),
  data: z.object({ upload_id: z.string(), upload_url: z.string().url(), expires_at: z.string() }),
});
type Intent = z.infer<typeof intentSchema>["data"];

type Phase =
  | { readonly kind: "loading" }
  | { readonly kind: "fatal"; readonly title?: string; readonly message: string }
  | { readonly kind: "ready"; readonly info: LinkInfo; readonly error: string | null; readonly busy: boolean }
  | { readonly kind: "put_failed"; readonly info: LinkInfo; readonly file: File; readonly intent: Intent; readonly busy: boolean }
  | { readonly kind: "done"; readonly info: LinkInfo; readonly fileName: string };

/** `POST` JSON tới API cùng origin; không ném theo mã trạng thái — chỗ gọi tự phân loại. */
async function postJson(path: string, body: Record<string, unknown>): Promise<{ status: number; json: unknown }> {
  const res = await fetch(path, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  return { status: res.status, json };
}

function errorCodeOf(json: unknown): string | null {
  const code = (json as { error?: { code?: unknown } } | undefined)?.error?.code;
  return typeof code === "string" ? code : null;
}

export default function NopFilePage() {
  const router = useRouter();
  // `undefined` = chưa đọc xong URL (đọc sau mount, tránh lệch hydration).
  const [urlState, setUrlState] = useState<{ readonly token: string | null; readonly path: string } | undefined>(
    undefined,
  );
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    setUrlState({
      token: new URLSearchParams(window.location.search).get("t"),
      path: `${window.location.pathname}${window.location.search}`,
    });
  }, []);

  function toLogin(path: string) {
    router.replace(`/dang-nhap?next=${encodeURIComponent(path)}`);
  }

  useEffect(() => {
    if (urlState === undefined) return;
    const token = urlState.token;
    if (token === null || token.trim() === "") {
      setPhase({ kind: "fatal", title: MISSING_TOKEN_TITLE, message: MISSING_TOKEN });
      return;
    }
    let huy = false;
    void postJson("/v1/me/upload-links/inspect", { token })
      .then(({ status, json }) => {
        if (huy) return;
        if (status === 401) return router.replace(`/dang-nhap?next=${encodeURIComponent(urlState.path)}`);
        if (status === 403) return setPhase({ kind: "fatal", title: NOT_STUDENT_TITLE, message: NOT_STUDENT });
        const parsed = inspectSchema.safeParse(json);
        if (status === 200 && parsed.success) return setPhase({ kind: "ready", info: parsed.data.data, error: null, busy: false });
        setPhase(
          errorCodeOf(json) === "INVALID_OR_EXPIRED_TOKEN"
            ? { kind: "fatal", title: LINK_UNUSABLE_TITLE, message: LINK_UNUSABLE }
            : { kind: "fatal", message: GENERIC_ERROR },
        );
      })
      .catch(() => {
        if (!huy) setPhase({ kind: "fatal", message: GENERIC_ERROR });
      });
    return () => {
      huy = true;
    };
  }, [urlState, router]);

  async function putToStorage(info: LinkInfo, chosen: File, intent: Intent) {
    setPhase({ kind: "put_failed", info, file: chosen, intent, busy: true });
    try {
      const res = await putFileToR2(intent.upload_url, chosen, resolveUploadMime(chosen));
      if (res.ok) return setPhase({ kind: "done", info, fileName: chosen.name });
    } catch {
      // mất mạng giữa chừng — rơi xuống nhánh thử lại như PUT không thành công
    }
    setPhase({ kind: "put_failed", info, file: chosen, intent, busy: false });
  }

  async function upload(info: LinkInfo) {
    if (urlState === undefined || urlState.token === null || file === null) return;
    const mimeType = resolveUploadMime(file);
    if (!ALLOWED_UPLOAD_MIME_TYPES.has(mimeType)) return setPhase({ kind: "ready", info, error: WRONG_TYPE, busy: false });
    if (file.size > MAX_UPLOAD_SIZE_BYTES) return setPhase({ kind: "ready", info, error: TOO_BIG, busy: false });

    setPhase({ kind: "ready", info, error: null, busy: true });
    let result: { status: number; json: unknown };
    try {
      result = await postJson("/v1/me/upload-links/upload-intents", {
        token: urlState.token,
        file_name: file.name,
        mime_type: mimeType,
        size_bytes: file.size,
      });
    } catch {
      return setPhase({ kind: "ready", info, error: GENERIC_ERROR, busy: false });
    }
    if (result.status === 401) return toLogin(urlState.path);
    const parsed = intentSchema.safeParse(result.json);
    if (result.status !== 201 || !parsed.success) {
      const code = errorCodeOf(result.json);
      if (code === "INVALID_OR_EXPIRED_TOKEN") return setPhase({ kind: "fatal", title: LINK_UNUSABLE_TITLE, message: LINK_UNUSABLE });
      return setPhase({ kind: "ready", info, error: submitAssignmentErrorMessage(code), busy: false });
    }
    await putToStorage(info, file, parsed.data.data);
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-[var(--hnca-khung-dt)] flex-col justify-center p-6">
      <div className="mb-8 flex justify-center">
        <Logo />
      </div>

      <h1 className="mb-6 flex items-center justify-center gap-2 kieu-headline tracking-[-0.02em]">
        <Upload className="size-5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
        <span>Nộp file bài tập</span>
      </h1>

      {phase.kind === "loading" ? (
        <LoadingState />
      ) : phase.kind === "fatal" ? (
        <ErrorState title={phase.title} message={phase.message} />
      ) : (
        <>
          <p className="mb-5 text-center kieu-than">
            <span className="font-medium">{phase.info.assignment.title}</span>
            <br />
            <span className="text-muted-foreground">
              {phase.info.cohort.code} · {phase.info.cohort.title}
            </span>
          </p>

          {phase.kind === "done" ? (
            <SuccessState
              title={`Đã tải lên ${phase.fileName}`}
              description="Bài CHƯA được nộp. Quay lại trợ lý AI và nhờ nộp bài — trợ lý sẽ cho anh/chị xem lại nội dung trước khi nộp."
            />
          ) : phase.kind === "put_failed" ? (
            phase.busy ? (
              <LoadingState />
            ) : (
              <ErrorState message={PUT_FAILED} onRetry={() => void putToStorage(phase.info, phase.file, phase.intent)} />
            )
          ) : (
            <>
              <label className="mb-3 block kieu-than font-medium" htmlFor="nop-file-input">
                Chọn file bài làm (PDF, ZIP, JSON, DOCX hoặc ảnh PNG, JPG, WebP, HEIC — tối đa 25 MB)
              </label>
              <input
                id="nop-file-input"
                type="file"
                accept={UPLOAD_FILE_ACCEPT}
                className="mb-4 block w-full kieu-than disabled:text-text-disabled"
                disabled={phase.busy}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <Button size="lg" disabled={file === null} loading={phase.busy} loadingText="Đang tải lên…" onClick={() => void upload(phase.info)}>
                Tải lên
              </Button>
              {phase.error !== null ? (
                <InlineAlert tone="danger" className="mt-4">
                  {phase.error}
                </InlineAlert>
              ) : null}
              <p className="mt-4 text-center kieu-body-admin text-muted-foreground">
                Link này chỉ dùng được một lần, hết hạn lúc{" "}
                {new Date(phase.info.expires_at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}.
              </p>
            </>
          )}
        </>
      )}
    </main>
  );
}
