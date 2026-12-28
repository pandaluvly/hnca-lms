"use client";

/**
 * "Tài liệu cho Bé Thông" (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` §3.4): danh sách + trạng thái nạp,
 * tải lên (xin link PUT ⇒ PUT thẳng lên kho ⇒ xác nhận), tải về, xoá có xác nhận. Quyền do server
 * quyết; màn này chỉ hiện đúng câu cho từng lỗi.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";
import {
  ApiError,
  confirmKnowledgeUpload,
  createKnowledgeUploadUrl,
  deleteKnowledgeDocument,
  getCohortKnowledgeDocuments,
  getCourseKnowledgeDocuments,
  getGlobalKnowledgeDocuments,
  getKnowledgeDownloadUrl,
  type KnowledgeScope,
} from "@/lib/api";
import type { KnowledgeDocument } from "@/lib/schemas";
import { putFileToR2 } from "@/lib/submit-flow";

const KNOWLEDGE_MAX_BYTES = 20 * 1024 * 1024;
const ACCEPT = ".pdf,.docx,.txt,.md";

export const KNOWLEDGE_MESSAGES = {
  wrongType: "Chỉ nhận tệp PDF, DOCX, TXT hoặc MD, không nhận ảnh. Nội dung tệp phải đúng với đuôi tệp.",
  tooLarge: "Tệp lớn hơn 20 MB. Hãy tách nhỏ tệp rồi tải lên lại.",
  putFailed: "Chưa tải được tệp lên kho lưu trữ. Kiểm tra mạng rồi thử lại.",
  notOnStorage: "Kho lưu trữ chưa nhận được tệp. Thử tải lên lại.",
  forbidden: "Tài khoản này không có quyền quản lý tài liệu ở đây.",
  notFound: "Tài liệu không còn nữa. Tải lại danh sách để xem bản mới nhất.",
  generic: "Lỗi từ hệ thống, chưa lưu được. Thử lại sau ít phút.",
  loadFailed: "Chưa tải được danh sách tài liệu.",
  repoManagedDelete:
    "Không xoá được ở đây vì bài này được nạp tự động từ bộ tài liệu của Bé Thông. Muốn gỡ bài, hãy bỏ bài khỏi bộ tài liệu đó.",
  repoManagedDownload: "Bài này được nạp tự động từ bộ tài liệu của Bé Thông nên không có tệp để tải.",
} as const;

function knowledgeFormatOf(fileName: string): "pdf" | "docx" | "txt" | "md" | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(fileName.trim())?.[1]?.toLowerCase();
  if (ext === "pdf" || ext === "docx" || ext === "txt" || ext === "md") return ext;
  if (ext === "markdown") return "md";
  return null;
}

function messageFor(err: unknown, action: "upload" | "download" | "delete"): string {
  if (err instanceof ApiError) {
    if (err.code === "KNOWLEDGE_DOCUMENT_REPO_MANAGED") {
      if (action === "delete") return KNOWLEDGE_MESSAGES.repoManagedDelete;
      if (action === "download") return KNOWLEDGE_MESSAGES.repoManagedDownload;
    }
    if (err.code === "INVALID_MIME_TYPE") return KNOWLEDGE_MESSAGES.wrongType;
    if (err.code === "FILE_SIZE_EXCEEDS_LIMIT") return KNOWLEDGE_MESSAGES.tooLarge;
    if (err.code === "UPLOAD_INTENT_UNVERIFIED") return KNOWLEDGE_MESSAGES.notOnStorage;
    if (err.kind === "forbidden") return KNOWLEDGE_MESSAGES.forbidden;
    if (err.kind === "not_found") return KNOWLEDGE_MESSAGES.notFound;
  }
  return KNOWLEDGE_MESSAGES.generic;
}

const STATUS_LABEL: Record<KnowledgeDocument["ingest_status"], string> = {
  pending: "Đang chờ nạp",
  ingested: "Đã nạp",
  failed: "Lỗi nạp",
};
const STATUS_CLASS: Record<KnowledgeDocument["ingest_status"], string> = {
  pending: "bg-secondary text-secondary-foreground",
  ingested: "bg-success-fill text-foreground",
  failed: "bg-danger-fill text-danger-ink",
};

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

function titleFromFileName(name: string): string {
  return name.replace(/\.[A-Za-z0-9]+$/, "").trim().slice(0, 200) || name.slice(0, 200);
}

function DocumentRow({ doc, scope, onChanged }: { doc: KnowledgeDocument; scope: KnowledgeScope; onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function download(): Promise<void> {
    setError(null);
    try {
      const url = await getKnowledgeDownloadUrl(scope, doc.id);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setError(messageFor(err, "download"));
    }
  }

  async function remove(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setDeleteError(null);
    try {
      await deleteKnowledgeDocument(scope, doc.id);
      setConfirming(false);
      onChanged();
    } catch (err) {
      setDeleteError(messageFor(err, "delete"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-[var(--radius)] border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words kieu-body-admin font-medium text-foreground">{doc.title}</p>
          <p className="mt-0.5 kieu-caption text-muted-foreground">
            {(doc.format ?? "tệp").toUpperCase()} · {formatSize(doc.size_bytes)} · {new Date(doc.created_at).toLocaleDateString("vi-VN")}
            {doc.uploaded_by_name ? ` · ${doc.uploaded_by_name}` : ""}
          </p>
          <span className={`mt-1 inline-block rounded-full px-2 py-0.5 kieu-caption font-medium ${STATUS_CLASS[doc.ingest_status]}`}>
            {STATUS_LABEL[doc.ingest_status]}
          </span>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => void download()}>Tải về</Button>
          <Button size="sm" variant="secondary" onClick={() => { setDeleteError(null); setConfirming(true); }} disabled={busy}>Xoá</Button>
        </div>
      </div>
      <Dialog
        open={confirming}
        tone="risk"
        busy={busy}
        onClose={() => setConfirming(false)}
        title={`Xoá tài liệu “${doc.title}”?`}
        description="Bé Thông sẽ không tra được tài liệu này nữa sau lượt nạp kế tiếp."
        confirm={{ label: "Xác nhận xoá", onClick: () => void remove(), loading: busy, loadingText: "Đang xoá…" }}
      >
        {deleteError === null ? null : <InlineAlert tone="danger">{deleteError}</InlineAlert>}
      </Dialog>
      {error !== null ? <InlineAlert tone="danger" className="mt-2">{error}</InlineAlert> : null}
    </li>
  );
}

function UploadForm({ scope, onUploaded }: { scope: KnowledgeScope; onUploaded: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const fileId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function pick(next: File | null): void {
    setError(null);
    setDone(null);
    setFile(next);
    if (next === null) return;
    if (knowledgeFormatOf(next.name) === null) setError(KNOWLEDGE_MESSAGES.wrongType);
    else if (next.size > KNOWLEDGE_MAX_BYTES) setError(KNOWLEDGE_MESSAGES.tooLarge);
    if (title.trim() === "") setTitle(titleFromFileName(next.name));
  }

  async function submit(): Promise<void> {
    if (file === null || busy) return;
    const format = knowledgeFormatOf(file.name);
    if (format === null) return setError(KNOWLEDGE_MESSAGES.wrongType);
    if (file.size > KNOWLEDGE_MAX_BYTES) return setError(KNOWLEDGE_MESSAGES.tooLarge);
    const finalTitle = title.trim() || titleFromFileName(file.name);
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const intent = await createKnowledgeUploadUrl(scope, { file_name: file.name, size_bytes: file.size });
      let put: { ok: boolean };
      try {
        put = await putFileToR2(intent.upload_url, file, intent.content_type);
      } catch {
        put = { ok: false };
      }
      if (!put.ok) {
        setError(KNOWLEDGE_MESSAGES.putFailed);
        return;
      }
      await confirmKnowledgeUpload(scope, { upload_id: intent.upload_id, format, title: finalTitle });
      setDone(`Đã tải lên “${finalTitle}”. Bé Thông sẽ đọc được sau lượt nạp kế tiếp.`);
      setFile(null);
      setTitle("");
      if (inputRef.current) inputRef.current.value = "";
      onUploaded();
    } catch (err) {
      setError(messageFor(err, "upload"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-[var(--radius)] border border-dashed p-3">
      {/* Input gốc ẩn khỏi mắt nhưng còn trong cây a11y (label "Chọn tệp"); nút thật bên dưới mở nó. */}
      <p id={`${fileId}-hint`} className="kieu-body-admin font-medium text-foreground">
        Tệp (PDF, DOCX, TXT, MD; tối đa 20 MB)
      </p>
      <input
        ref={inputRef}
        id={fileId}
        type="file"
        accept={ACCEPT}
        aria-label="Chọn tệp"
        aria-describedby={`${fileId}-hint`}
        tabIndex={-1}
        className="sr-only"
        onChange={(e) => pick(e.target.files?.[0] ?? null)}
        disabled={busy}
      />
      <div className="mt-1 flex min-w-0 items-center gap-3">
        <Button size="sm" variant="secondary" onClick={() => inputRef.current?.click()} disabled={busy}>
          Chọn tệp
        </Button>
        <span data-testid="ten-tep" className="min-w-0 truncate kieu-body-admin text-muted-foreground">
          {file?.name ?? "Chưa chọn tệp"}
        </span>
      </div>
      <Input
        type="text"
        label="Tên hiển thị"
        value={title}
        maxLength={200}
        onChange={(e) => setTitle(e.target.value)}
        className="mt-3"
        disabled={busy}
      />
      <Button className="mt-3" size="sm" onClick={() => void submit()} disabled={file === null} loading={busy} loadingText="Đang tải lên…">
        Tải lên
      </Button>
      {error !== null ? <InlineAlert tone="danger" className="mt-2">{error}</InlineAlert> : null}
      {done !== null ? <InlineAlert tone="success" className="mt-2">{done}</InlineAlert> : null}
    </div>
  );
}

type ListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; documents: KnowledgeDocument[] };

function useDocuments(load: () => Promise<KnowledgeDocument[]>): { state: ListState; reload: () => void } {
  const [state, setState] = useState<ListState>({ status: "loading" });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let alive = true;
    loadRef
      .current()
      .then((documents) => { if (alive) setState({ status: "ready", documents }); })
      .catch((err: unknown) => {
        if (!alive) return;
        const forbidden = err instanceof ApiError && err.kind === "forbidden";
        setState({ status: "error", message: forbidden ? KNOWLEDGE_MESSAGES.forbidden : KNOWLEDGE_MESSAGES.loadFailed });
      });
    return () => { alive = false; };
  }, [tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { state, reload };
}

function KnowledgeDocumentsSection({
  scope,
  heading,
  hint,
  load,
}: {
  scope: KnowledgeScope;
  heading: string;
  hint: string;
  load: () => Promise<KnowledgeDocument[]>;
}) {
  const { state, reload } = useDocuments(load);
  return (
    <SectionCard title={heading}>
      <p className="kieu-body-admin text-muted-foreground">{hint}</p>
      {state.status === "loading" ? <p className="mt-3 kieu-body-admin text-muted-foreground">Đang tải danh sách…</p> : null}
      {state.status === "error" ? (
        <div className="mt-3">
          <InlineAlert tone="danger">{state.message}</InlineAlert>
          <Button className="mt-2" size="sm" variant="secondary" onClick={reload}>Thử lại</Button>
        </div>
      ) : null}
      {state.status === "ready" ? (
        state.documents.length === 0 ? (
          <p className="mt-3 kieu-body-admin text-muted-foreground">Chưa có tài liệu nào.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {state.documents.map((doc) => <DocumentRow key={doc.id} doc={doc} scope={scope} onChanged={reload} />)}
          </ul>
        )
      ) : null}
      {state.status === "ready" ? <UploadForm scope={scope} onUploaded={reload} /> : null}
    </SectionCard>
  );
}

/**
 * Mục tài liệu trên trang lớp. `includeCourse` (trang quản trị) thêm mục tài liệu của khoá chứa lớp;
 * giảng viên không thấy mục khoá vì chỉ quản trị được tải tài liệu khoá.
 */
export function CohortKnowledgeDocuments({ cohortId, includeCourse }: { cohortId: string; includeCourse: boolean }) {
  const [course, setCourse] = useState<{ id: string; title: string } | null>(null);
  const loadCohort = useCallback(async () => {
    const data = await getCohortKnowledgeDocuments(cohortId);
    setCourse({ id: data.course_id, title: data.course_title });
    return data.documents;
  }, [cohortId]);
  const courseId = course?.id ?? null;
  const loadCourse = useCallback(async () => (courseId === null ? [] : getCourseKnowledgeDocuments(courseId)), [courseId]);

  return (
    <div className="mt-6 flex flex-col gap-4">
      <KnowledgeDocumentsSection
        scope={{ kind: "cohort", cohortId }}
        heading="Tài liệu cho Bé Thông: riêng lớp này"
        hint="Chỉ học viên đang học lớp này được Bé Thông tra cứu các tài liệu dưới đây."
        load={loadCohort}
      />
      {includeCourse && courseId !== null ? (
        <KnowledgeDocumentsSection
          key={courseId}
          scope={{ kind: "course", courseId }}
          heading={`Tài liệu cho Bé Thông: cả khoá ${course?.title ?? ""}`.trim()}
          hint="Học viên đang học mọi lớp của khoá này đều được Bé Thông tra cứu các tài liệu dưới đây."
          load={loadCourse}
        />
      ) : null}
    </div>
  );
}

/** Kiến thức chung cho mọi khoá (`.ai/DC-tai-lieu-kien-thuc-chung.md`) — trang `/quan-tri/kien-thuc-chung`. */
export function GlobalKnowledgeDocuments() {
  return (
    <KnowledgeDocumentsSection
      scope={{ kind: "global" }}
      heading="Kiến thức chung (mọi khoá)"
      hint="Học viên đang học bất kỳ lớp nào, và giảng viên khi hỏi trong lớp, đều được Bé Thông tra cứu các tài liệu dưới đây."
      load={getGlobalKnowledgeDocuments}
    />
  );
}
