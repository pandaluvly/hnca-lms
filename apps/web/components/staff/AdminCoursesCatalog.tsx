"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronRight, ImagePlus, Trash2 } from "lucide-react";
import { CourseCover } from "@/components/course/CourseCover";
import { InlineAlert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { SectionCard } from "@/components/ui/section-card";
import { Switch } from "@/components/ui/switch";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import {
  createCourseThumbnailUploadUrl,
  getAdminCourses,
  removeCourseThumbnail,
  setCourseListed,
  setCourseThumbnail,
} from "@/lib/api";
import { putFileToR2 } from "@/lib/submit-flow";
import type { AdminCourse, AdminCourseCohort } from "@/lib/schemas";
import { cohortStatusBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";

const LOI_LUU = "Chưa lưu được — thử lại.";

/** Cùng hợp đồng API ảnh bìa: jpeg/png/webp, tối đa 5 MiB. */
const THUMBNAIL_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;

/**
 * Ảnh bìa của một khoá: xin URL PUT → PUT ảnh thẳng lên R2 → gán cho khoá. Kiểm loại và dung lượng
 * ngay trên trình duyệt để không xin URL cho tệp chắc chắn bị từ chối; server vẫn kiểm lại lúc gán.
 */
function CourseThumbnailField({ courseId, title, initialUrl }: { courseId: string; title: string; initialUrl: string | null }) {
  const [url, setUrl] = useState(initialUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();

  async function upload(file: File): Promise<void> {
    setError(null);
    if (!(THUMBNAIL_MIMES as readonly string[]).includes(file.type)) {
      setError("Chỉ nhận ảnh JPG, PNG hoặc WebP.");
      return;
    }
    if (file.size > MAX_THUMBNAIL_BYTES) {
      setError("Ảnh lớn hơn 5 MB — chọn ảnh nhỏ hơn.");
      return;
    }
    setBusy(true);
    try {
      const intent = await createCourseThumbnailUploadUrl(courseId, { mime_type: file.type, size_bytes: file.size });
      const put = await putFileToR2(intent.upload_url, file, file.type);
      if (!put.ok) {
        setError("Tải ảnh lên không thành công — thử lại.");
        return;
      }
      setUrl(await setCourseThumbnail(courseId, intent.storage_key));
    } catch {
      setError(LOI_LUU);
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      await removeCourseThumbnail(courseId);
      setUrl(null);
    } catch {
      setError(LOI_LUU);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="w-full sm:w-40 sm:shrink-0">
      <CourseCover title={title} thumbnailUrl={url} className="rounded-[var(--radius)]" />
      <div className="mt-1 flex flex-wrap items-center gap-x-3">
        <label
          htmlFor={inputId}
          className={`inline-flex min-h-11 cursor-pointer items-center gap-1 kieu-body-admin font-medium text-primary ${busy ? "pointer-events-none text-text-on-disabled" : ""}`}
        >
          <ImagePlus aria-hidden="true" className="size-4" />
          {url === null ? "Thêm ảnh bìa" : "Đổi ảnh bìa"}
        </label>
        <input
          id={inputId}
          type="file"
          accept={THUMBNAIL_MIMES.join(",")}
          aria-label={`Chọn ảnh bìa cho khoá ${title}`}
          className="sr-only"
          disabled={busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file !== undefined) void upload(file);
          }}
        />
        {url !== null ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void remove()}
            className="inline-flex min-h-11 items-center gap-1 kieu-body-admin font-medium text-danger-ink disabled:text-text-on-disabled"
          >
            <Trash2 aria-hidden="true" className="size-4" />
            Gỡ ảnh bìa
          </button>
        ) : null}
      </div>
      {busy ? <p role="status" className="kieu-caption text-muted-foreground">Đang lưu ảnh bìa…</p> : null}
      {error !== null ? <InlineAlert tone="danger" className="mt-1">{error}</InlineAlert> : null}
    </div>
  );
}

function CourseRow({ course }: { course: AdminCourse }) {
  const [listed, setListed] = useState(course.hien_tren_danh_muc);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle(): Promise<void> {
    if (busy) return;
    const next = !listed;
    setBusy(true);
    setError(null);
    try {
      setListed(await setCourseListed(course.id, next));
    } catch {
      setError(LOI_LUU);
    } finally {
      setBusy(false);
    }
  }

  const labelId = `khoa-${course.id}`;
  return (
    <li className="rounded-[var(--radius)] border border-border px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
      <CourseThumbnailField courseId={course.id} title={course.title} initialUrl={course.thumbnailUrl ?? null} />
      <div className="min-w-0 flex-1">
        <p id={labelId} className="kieu-than font-medium">{course.title}</p>
        <p className="kieu-caption text-text-tertiary">
          {course.slug} · {course.cohorts.length} lớp · {course.open_cohorts} đang mở/sắp mở
        </p>
        {error !== null ? <InlineAlert tone="danger" className="mt-1">{error}</InlineAlert> : null}
      </div>
      <Switch
        aria-labelledby={labelId}
        checked={listed}
        busy={busy}
        onCheckedChange={() => void toggle()}
        stateLabels={{ on: "Đang hiện", off: "Đang ẩn" }}
        className="shrink-0"
      />
      </div>
      <CohortList courseTitle={course.title} cohorts={course.cohorts} />
    </li>
  );
}

/** Các lớp của một khoá, mỗi lớp mở trang lớp `/quan-tri/{id}`. */
function CohortList({ courseTitle, cohorts }: { courseTitle: string; cohorts: readonly AdminCourseCohort[] }) {
  if (cohorts.length === 0) return <p className="mt-2 kieu-caption text-text-tertiary">Chưa có lớp nào.</p>;
  return (
    <ul aria-label={`Lớp của khoá ${courseTitle}`} className="mt-2 list-none space-y-1 border-t border-border p-0 pt-2">
      {cohorts.map((c) => (
        <li key={c.id}>
          <Link
            href={`/quan-tri/${c.id}`}
            className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-[var(--radius)] px-2 py-1 hover:bg-primary-fill"
          >
            <span className="min-w-0 flex-1 basis-48 line-clamp-2 break-words kieu-than">
              <span className="font-medium">{c.code}</span> · {c.title}
            </span>
            <span className="flex shrink-0 items-center gap-2 kieu-caption text-muted-foreground">
              <Badge badge={cohortStatusBadge(c.status)} />
              {c.enrolled_count}/{c.capacity}
              <ChevronRight aria-hidden="true" className="size-4" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Thẻ "Khoá học và lớp" trên `/quan-tri/he-thong`: cây Khoá học → Lớp, kèm công tắc hiện khoá trên trang Khoá học của học viên. */
export function AdminCoursesCatalog() {
  const state = useAsync("admin-courses", getAdminCourses);
  return (
    <SectionCard title="Khoá học và lớp">
      <p className="kieu-body-admin text-muted-foreground">
        Mỗi khoá kèm các lớp của nó; bấm lớp để vào trang lớp. Công tắc quyết định khoá có hiện trên trang "Khoá học" của
        học viên không (khoá mới mặc định ẩn).
      </p>
      {state.status === "loading" ? <div className="mt-3"><LoadingState /></div> : null}
      {state.status === "error" ? <div className="mt-3"><ErrorState message={state.message} onRetry={state.reload} /></div> : null}
      {state.status === "ready" ? (
        state.data.length === 0 ? (
          <div className="mt-3"><EmptyState title="Chưa có khoá nào." /></div>
        ) : (
          <ul className="mt-3 list-none space-y-2 p-0">
            {state.data.map((c) => <CourseRow key={c.id} course={c} />)}
          </ul>
        )
      ) : null}
    </SectionCard>
  );
}
