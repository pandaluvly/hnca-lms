import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";

/**
 * Văn bản của một bài viết khi đưa vào kho Bé Thông (`.ai/DC-thu-vien-pr2-viet-duyet.md` H14):
 * `# <tiêu đề>`, rồi phụ đề nếu có, rồi nội dung. Ảnh `anh:<id>` chỉ còn chú thích chữ (không có URL), dòng định nghĩa
 * liên kết trỏ `anh:<id>` bị bỏ.
 *
 * Ảnh được nhận diện bằng đúng parser của bộ kiểm H8 (`mdast-util-from-markdown`), nên mọi dạng viết mà bộ kiểm chấp nhận —
 * đích trong `<…>`, tiêu đề nháy đơn/kép/ngoặc tròn, ảnh kiểu tham chiếu — đều mất URL. Chuỗi nằm trong khối code là chữ,
 * không phải ảnh, nên giữ nguyên.
 */

const ANH_NOI_BO = /^anh:[1-9][0-9]*$/;

interface Sua {
  tu: number;
  den: number;
  thay: string;
}

function lienKetAnhNoiBo(url: string | null | undefined): boolean {
  return typeof url === "string" && ANH_NOI_BO.test(url);
}

function thanKhongUrlAnh(noiDungMd: string): string {
  const goc = fromMarkdown(noiDungMd);
  const dinhNghia = new Map<string, string>();
  const nut: Nodes[] = [];
  const duyet = (node: Nodes): void => {
    nut.push(node);
    if ("children" in node) for (const con of node.children as Nodes[]) duyet(con);
  };
  duyet(goc);
  // Định nghĩa đầu tiên của một nhãn là định nghĩa có hiệu lực (CommonMark).
  for (const node of nut) if (node.type === "definition" && !dinhNghia.has(node.identifier)) dinhNghia.set(node.identifier, node.url);

  const sua: Sua[] = [];
  for (const node of nut) {
    const vitri = node.position;
    if (vitri === undefined || vitri.start.offset === undefined || vitri.end.offset === undefined) continue;
    const [tu, den] = [vitri.start.offset, vitri.end.offset];
    if (node.type === "image" && lienKetAnhNoiBo(node.url)) sua.push({ tu, den, thay: (node.alt ?? "").trim() });
    else if (node.type === "imageReference" && lienKetAnhNoiBo(dinhNghia.get(node.identifier))) sua.push({ tu, den, thay: (node.alt ?? "").trim() });
    else if (node.type === "definition" && lienKetAnhNoiBo(node.url)) sua.push({ tu, den, thay: "" });
  }
  let ra = noiDungMd;
  for (const { tu, den, thay } of sua.sort((a, b) => b.tu - a.tu)) ra = ra.slice(0, tu) + thay + ra.slice(den);
  return ra;
}

export function noiDungChoKho(tieuDe: string, phuDe: string | null, noiDungMd: string): string {
  const phu = phuDe === null || phuDe.trim() === "" ? "" : `${phuDe.trim()}\n\n`;
  return `# ${tieuDe}\n\n${phu}${thanKhongUrlAnh(noiDungMd)}`;
}
