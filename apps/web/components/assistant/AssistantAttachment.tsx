import { FileText } from "lucide-react";
import type { AssistantSessionTurn } from "@/lib/schemas";

const DOCUMENT_LABELS: Record<string, string> = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "text/plain": "TXT",
  "text/csv": "CSV",
};

type Props = {
  readonly tep: NonNullable<AssistantSessionTurn["tep"]>;
  readonly preview?: boolean;
};

export function AssistantAttachment({ tep, preview = false }: Props) {
  const image = tep.mime === "image/jpeg" || tep.mime === "image/png" || tep.mime === "image/webp";
  if (image) {
    return <img src={tep.url} alt={preview ? "Xem trước tệp đính kèm" : `Tệp đính kèm: ${tep.ten}`} className="max-h-52 max-w-full rounded-[var(--radius)] object-contain" />;
  }

  const chip = <><FileText aria-hidden="true" className="shrink-0" /><span className="min-w-0 flex-1 truncate">{tep.ten}</span><span className="shrink-0 kieu-caption text-muted-foreground">{DOCUMENT_LABELS[tep.mime] ?? "Tệp"}</span></>;
  return preview ? (
    <span className="flex min-w-0 items-center gap-2 rounded-[var(--radius)] border bg-background p-2 kieu-body-admin">{chip}</span>
  ) : (
    <a href={tep.url} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-2 rounded-[var(--radius)] border bg-background p-2 kieu-body-admin" aria-label={`Mở tệp đính kèm ${tep.ten}`}>
      {chip}
    </a>
  );
}
