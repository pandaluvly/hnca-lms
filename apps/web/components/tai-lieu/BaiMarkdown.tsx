"use client";

import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { chuCaiTen, hrefAnToan, idTieuDeTheoDong, tachLoiKe, urlAnhCuaBai } from "@/lib/tai-lieu";
import { AvatarChu } from "./AvatarChu";
import { MermaidKhoi } from "./MermaidKhoi";

/**
 * Thân bài markdown của mục Tài liệu (DC H3). An toàn bằng cấu trúc, không bằng lọc:
 *  - KHÔNG lắp `rehype-raw`, nên HTML thô (`<script>`, `<img onerror>`) bị bỏ hẳn, không thành phần tử;
 *  - `allowedElements` là danh sách cho phép; thẻ ngoài danh sách chỉ giữ chữ bên trong;
 *  - `urlTransform` quyết cả hai loại địa chỉ: `href` chỉ http/https/mailto; `src` của ảnh chỉ `anh:<id>` có trong mảng `anh`
 *    của chính bài này. Ảnh không ra URL (ảnh bài khác, địa chỉ ngoài) hiện chú thích chữ.
 */

const PHAN_TU_CHO_PHEP = [
  "p", "br", "strong", "em", "del", "ul", "ol", "li", "a", "h1", "h2", "h3", "h4",
  "blockquote", "code", "pre", "hr", "table", "thead", "tbody", "tr", "th", "td", "img",
] as const;

type NutMarkdown = { type: string; position?: { start: { line: number } }; children?: NutMarkdown[]; data?: { hProperties?: { id?: string } } };

/** Plugin remark gắn cho mỗi tiêu đề `id` đã cấp cho dòng của nó. */
function ganIdTieuDe(idTheoDong: ReadonlyMap<number, string>) {
  return () => (cay: NutMarkdown) => {
    const duyet = (nut: NutMarkdown) => {
      const id = nut.type === "heading" ? idTheoDong.get(nut.position?.start.line ?? 0) : undefined;
      if (id !== undefined) nut.data = { ...nut.data, hProperties: { ...nut.data?.hProperties, id } };
      nut.children?.forEach(duyet);
    };
    duyet(cay);
  };
}

/** Chữ thuần của một cây React (chữ mở đầu của khối trích dẫn, mã trong khối code). */
function chuCuaNut(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(chuCuaNut).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return chuCuaNut(node.props.children);
  return "";
}

const DAU_DOC_NHANH = /^\s*Đọc nhanh\s*:\s*/i;

function boDauDocNhanh(node: ReactNode): ReactNode {
  let daBo = false;
  const duyet = (n: ReactNode): ReactNode => {
    if (daBo) return n;
    if (typeof n === "string") {
      if (n.trim() === "") return n;
      daBo = true;
      return n.replace(DAU_DOC_NHANH, "");
    }
    if (Array.isArray(n)) return n.map((x, i) => <span key={i} className="contents">{duyet(x)}</span>);
    if (isValidElement<{ children?: ReactNode }>(n)) {
      return { ...n, props: { ...n.props, children: duyet(n.props.children) } } as ReactElement;
    }
    return n;
  };
  return duyet(node);
}

function taoThanhPhan(): Components {
  return {
    h1: ({ node: _n, id, children }) => <h2 id={id} className="mt-10 mb-4 scroll-mt-24 kieu-reading-h2 text-foreground">{children}</h2>,
    h2: ({ node: _n, id, children }) => <h2 id={id} className="mt-10 mb-4 scroll-mt-24 kieu-reading-h2 text-foreground">{children}</h2>,
    h3: ({ node: _n, children }) => <h3 className="mt-7 mb-3 kieu-reading-h3 text-foreground">{children}</h3>,
    h4: ({ node: _n, children }) => <h4 className="mt-5 mb-2 kieu-reading-body font-semibold text-foreground">{children}</h4>,
    p: ({ node, children }) => {
      const con = node?.children ?? [];
      const chiMotAnh = con.length === 1 && con[0]?.type === "element" && con[0].tagName === "img";
      return chiMotAnh ? <>{children}</> : <p className="my-5 kieu-reading-body text-foreground">{children}</p>;
    },
    // `urlTransform` trả chuỗi rỗng cho địa chỉ bị chặn: chỉ còn chữ, không có thẻ `a`.
    a: ({ node: _n, href, children }) =>
      !href ? (
        <>{children}</>
      ) : (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-words text-primary underline underline-offset-2 hover:text-primary-ink">
          {children}
        </a>
      ),
    strong: ({ node: _n, children }) => <strong className="font-semibold">{children}</strong>,
    ul: ({ node: _n, children }) => <ul className="my-5 list-disc pl-6 kieu-reading-body marker:text-text-tertiary [&_ol]:my-2 [&_ul]:my-2">{children}</ul>,
    ol: ({ node: _n, children }) => <ol className="my-5 list-decimal pl-6 kieu-reading-body marker:font-semibold marker:text-primary-ink [&_ol]:my-2 [&_ul]:my-2">{children}</ol>,
    li: ({ node: _n, children }) => <li className="my-2 pl-1 text-foreground">{children}</li>,
    hr: () => <hr className="my-8 border-0 border-t border-border-separator" />,
    blockquote: ({ node: _n, children }) => {
      const doanDau = Children.toArray(children).find((c) => isValidElement(c));
      if (doanDau !== undefined && DAU_DOC_NHANH.test(chuCuaNut(doanDau))) {
        return (
          <aside className="my-6 flex flex-col gap-2 rounded-[var(--radius)] border-l-4 border-primary bg-surface-selected px-6 py-5">
            <p className="m-0 kieu-label-sm uppercase font-bold text-primary-ink">Đọc nhanh</p>
            <div className="kieu-reading-body text-foreground [&_p]:m-0">{boDauDocNhanh(children)}</div>
          </aside>
        );
      }
      return <blockquote className="my-5 border-l-4 border-border-separator pl-5 text-text-secondary [&_p]:my-2">{children}</blockquote>;
    },
    pre: ({ node: _n, children }) => {
      const code = Children.toArray(children).find((c): c is ReactElement<{ className?: string; children?: ReactNode }> => isValidElement(c));
      const ngonNgu = /language-([\w-]+)/.exec(code?.props.className ?? "")?.[1];
      const noiDung = chuCuaNut(code?.props.children).replace(/\n$/, "");
      if (ngonNgu === "mermaid") return <div className="my-6"><MermaidKhoi code={noiDung} /></div>;
      return (
        <pre className="my-6 overflow-x-auto rounded-[var(--radius)] bg-surface-sunken p-4 kieu-body-admin text-foreground">
          <code>{noiDung}</code>
        </pre>
      );
    },
    code: ({ node: _n, children }) => <code className="rounded-[var(--hnca-radius-menu-item)] bg-surface-sunken px-1.5 py-0.5 break-words">{children}</code>,
    table: ({ node: _n, children }) => (
      <div className="my-6 overflow-x-auto rounded-[var(--radius)] border border-border-separator">
        <table className="w-full border-collapse text-left kieu-body">{children}</table>
      </div>
    ),
    thead: ({ node: _n, children }) => <thead className="bg-surface-sunken">{children}</thead>,
    tr: ({ node: _n, children }) => <tr className="border-t border-border-separator first:border-t-0 align-top">{children}</tr>,
    th: ({ node: _n, children }) => <th className="px-4 py-3 kieu-body-strong text-foreground">{children}</th>,
    td: ({ node: _n, children }) => <td className="px-4 py-3 text-foreground">{children}</td>,
    img: ({ node: _n, src, alt }) => {
      const url = typeof src === "string" && src !== "" ? src : null;
      return (
        <figure className="my-6 flex flex-col gap-3">
          {url === null ? null : <img src={url} alt={alt ?? ""} loading="lazy" decoding="async" className="block h-auto max-w-full rounded-[var(--radius-lg)] border border-border-separator" />}
          {alt === undefined || alt === "" ? null : <figcaption className="kieu-body-admin italic text-text-secondary">{alt}</figcaption>}
        </figure>
      );
    },
  };
}

type Anh = readonly { readonly id: string; readonly url: string }[];

function PhanMarkdown({ markdown, anh, idTieuDe }: { readonly markdown: string; readonly anh: Anh; readonly idTieuDe: ReadonlyMap<number, string> }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, ganIdTieuDe(idTieuDe)]}
      allowedElements={PHAN_TU_CHO_PHEP}
      unwrapDisallowed
      urlTransform={(url, key) => (key === "src" ? (urlAnhCuaBai(url, anh) ?? "") : hrefAnToan(url))}
      components={taoThanhPhan()}
    >
      {markdown}
    </ReactMarkdown>
  );
}

/** Khối lời kể (frame 496:5152): ảnh chữ cái người kể, tên người kể, rồi các đoạn kể. Dòng mở và dòng đóng của quy ước không hiện. */
function LoiKe({ nguoi, markdown, anh, idTieuDe }: { readonly nguoi: string; readonly markdown: string; readonly anh: Anh; readonly idTieuDe: ReadonlyMap<number, string> }) {
  const tenKhongNgoac = nguoi.replace(/\s*\([^)]*\)/g, "").trim();
  return (
    <aside data-slot="loi-ke" aria-label={`${nguoi} kể`} className="my-6 flex gap-4 rounded-[var(--radius-lg)] bg-muted p-6">
      <AvatarChu hoTen={chuCaiTen(tenKhongNgoac) === "" ? nguoi : tenKhongNgoac} kichCo="md" className="bg-primary-fill text-primary" />
      <div className="flex min-w-0 flex-1 flex-col gap-3 [&_p]:my-0">
        <p className="m-0 kieu-body-admin-strong text-text-secondary">{nguoi} kể</p>
        <PhanMarkdown markdown={markdown} anh={anh} idTieuDe={idTieuDe} />
      </div>
    </aside>
  );
}

export function BaiMarkdown({ markdown, anh }: { readonly markdown: string; readonly anh: Anh }) {
  const daCap = new Set<string>();
  const cacDoan = tachLoiKe(markdown).map((doan) => ({ doan, idTieuDe: idTieuDeTheoDong(doan.md, daCap) }));
  return (
    <div data-slot="than-bai">
      {cacDoan.map(({ doan, idTieuDe }, i) =>
        doan.loai === "ke" ? (
          <LoiKe key={i} nguoi={doan.nguoi} markdown={doan.md} anh={anh} idTieuDe={idTieuDe} />
        ) : (
          <PhanMarkdown key={i} markdown={doan.md} anh={anh} idTieuDe={idTieuDe} />
        ),
      )}
    </div>
  );
}
