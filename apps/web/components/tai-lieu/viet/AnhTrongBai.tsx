"use client";

/**
 * Node ảnh trong trình soạn (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H4): ảnh, ô "Thêm chú thích ảnh (bắt buộc)" ngay dưới, và khối cảnh báo
 * khi ảnh chưa có chú thích. Chú thích là `alt` của `![chú thích](anh:<id>)`; Bé Thông chỉ đọc chú thích nên ảnh không chú thích bị bỏ.
 */

import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { InlineAlert } from "@/components/ui/alert";

export function AnhTrongBai({ node, updateAttributes, extension, selected }: NodeViewProps) {
  const src = typeof node.attrs.src === "string" ? node.attrs.src : "";
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const layUrl = (extension.options as { layUrl?: (s: string) => string | null }).layUrl;
  const url = layUrl?.(src) ?? null;
  const thieu = alt.trim() === "";
  return (
    <NodeViewWrapper as="figure" data-slot="anh-bai" data-thieu-chu-thich={thieu ? "" : undefined} className="my-5 flex flex-col gap-3" contentEditable={false}>
      {url === null ? (
        <div className="flex min-h-24 items-center justify-center rounded-[var(--radius-lg)] border border-border-separator bg-surface-sunken kieu-body-admin text-text-secondary">Ảnh của bài</div>
      ) : (
        <img
          src={url}
          alt={alt}
          draggable={false}
          className={`block h-auto max-w-full rounded-[var(--radius-lg)] border ${selected ? "border-primary" : "border-border-separator"}`}
        />
      )}
      <div className="flex flex-col gap-1.5">
        <label className="kieu-body-admin-strong text-foreground">
          Chú thích ảnh (bắt buộc)
          <input
            type="text"
            data-chu-thich-anh=""
            value={alt}
            maxLength={300}
            placeholder="Thêm chú thích ảnh (bắt buộc)"
            aria-invalid={thieu ? true : undefined}
            onChange={(e) => updateAttributes({ alt: e.target.value.replace(/[\r\n[\]]/g, " ") })}
            className="kieu-than mt-1.5 block min-h-[var(--hnca-control-md)] w-full rounded-[var(--radius)] border border-border-control bg-card px-3.5 font-normal text-foreground placeholder:text-text-tertiary aria-invalid:border-danger-ink"
          />
        </label>
        {thieu ? (
          <InlineAlert tone="warning" title="Ảnh chưa có chú thích">
            Bé Thông không xem được ảnh, chỉ đọc chú thích. Viết 1–2 câu mô tả đủ nội dung ảnh. Ảnh không chú thích chưa gửi duyệt được.
          </InlineAlert>
        ) : null}
      </div>
    </NodeViewWrapper>
  );
}
