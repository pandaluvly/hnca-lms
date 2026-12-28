/**
 * Cắt tài liệu markdown (`text/markdown`) theo mục để Bé Thông tìm đúng đoạn:
 * - Mục mới ở mỗi tiêu đề `##`; `###` là mục con, tên mục ghi dạng "Mục lớn > Mục con".
 * - Không cắt giữa bảng, danh sách, khối code, trích dẫn. Trần `maxWords` chỉ để gom và tách đoạn văn xuôi;
 *   bảng, danh sách, khối code nằm trọn một đoạn khi thân không quá `maxBlockWords`. Khối dài hơn nữa mới bị tách:
 *   bảng tách theo dòng (lặp lại hai dòng đầu bảng), code mở/đóng lại rào ở mỗi phần, danh sách tách theo mục.
 * - Bỏ khối ```mermaid (ký hiệu sơ đồ), giữ dòng "Sơ đồ: ..." viết bằng lời ngay dưới.
 * - Ảnh `![chú thích](đường dẫn)` thay bằng chú thích; ảnh không có chú thích bị bỏ.
 * - Mỗi đoạn mở đầu bằng "Bài: <tên bài> > Mục: <tên mục>" để đoạn đứng riêng vẫn rõ ngữ cảnh.
 * Quy chuẩn viết bài tương ứng: `.ai/QUY-CHUAN-BAI-VIET.md`.
 */

export interface MarkdownChunk {
  sectionTitle: string;
  content: string;
}

export interface MarkdownChunkLimits {
  /** Mục con ngắn hơn ngưỡng này được gộp với mục con kế tiếp cùng mục lớn. */
  minWords: number;
  /** Trần số từ phần thân một đoạn văn xuôi (không tính dòng "Bài: ... > Mục: ..."). */
  maxWords: number;
  /**
   * Trần số từ của một khối bảng, danh sách hoặc code còn giữ nguyên một đoạn. Khối dài hơn mới bị tách.
   * Mặc định 2000 từ: `gemini-embedding-2` nhận tối đa 8.192 token, và 2000 từ tiếng Việt còn nằm dưới trần đó.
   */
  maxBlockWords: number;
}

export const DEFAULT_MARKDOWN_CHUNK_LIMITS: MarkdownChunkLimits = {
  minWords: 80,
  maxWords: 500,
  maxBlockWords: 2000,
};

type BlockKind = "paragraph" | "table" | "list" | "code" | "quote";

interface Block {
  kind: BlockKind;
  lines: string[];
}

interface Section {
  h2: string | null;
  h3: string | null;
  blocks: Block[];
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
}

function blockText(block: Block): string {
  return block.lines.join("\n").trim();
}

const FENCE = /^\s*(```|~~~)/;
// Dấu # đóng tiêu đề chỉ tính khi có dấu cách đứng trước (CommonMark): "## Học C#" giữ nguyên "Học C#".
const HEADING = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s+/;
const TABLE_ROW = /^\s*\|/;
const QUOTE = /^\s*>/;
const IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;

function replaceImages(line: string): string {
  return line.replace(IMAGE, (_m, alt: string) => (alt.trim() ? `(Hình: ${alt.trim()})` : ""));
}

/** Tách markdown thành các mục, mỗi mục là danh sách khối. */
function parseSections(markdown: string): Section[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const sections: Section[] = [{ h2: null, h3: null, blocks: [] }];
  let current = sections[0]!;
  let block: Block | null = null;

  const flush = () => {
    if (block && blockText(block).length > 0) current.blocks.push(block);
    block = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;

    const fence = FENCE.exec(raw);
    if (fence) {
      flush();
      const marker = fence[1]!;
      const isMermaid = /^\s*(```|~~~)\s*mermaid\b/i.test(raw);
      const body: string[] = [raw];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(marker)) {
        body.push(lines[i]!);
        i++;
      }
      if (i < lines.length) body.push(lines[i]!);
      if (!isMermaid) current.blocks.push({ kind: "code", lines: body });
      continue;
    }

    const heading = HEADING.exec(raw);
    if (heading) {
      flush();
      const level = heading[1]!.length;
      const title = heading[2]!.trim();
      if (level === 1) continue; // tên bài đã có ở `document.title`
      if (title.length === 0) continue; // tiêu đề rỗng: nội dung theo sau vẫn thuộc mục hiện tại
      if (level === 2) {
        current = { h2: title, h3: null, blocks: [] };
        sections.push(current);
      } else if (level === 3) {
        current = { h2: current.h2, h3: title, blocks: [] };
        sections.push(current);
      } else {
        // `####` trở xuống: giữ làm một dòng chữ đậm trong mục hiện tại.
        current.blocks.push({ kind: "paragraph", lines: [title] });
      }
      continue;
    }

    if (raw.trim().length === 0) {
      // Dòng trống kết thúc đoạn văn, bảng, trích dẫn; danh sách thì chỉ kết thúc khi dòng sau không còn là mục/dòng thụt lề.
      if (block?.kind === "list") {
        const next = lines[i + 1];
        if (next !== undefined && (LIST_ITEM.test(next) || /^\s{2,}\S/.test(next))) continue;
      }
      flush();
      continue;
    }

    const line = replaceImages(raw);
    if (line.trim().length === 0) continue;

    const kind: BlockKind = TABLE_ROW.test(line)
      ? "table"
      : QUOTE.test(line)
        ? "quote"
        : LIST_ITEM.test(line)
          ? "list"
          : "paragraph";

    if (block) {
      const continuesList = block.kind === "list" && (kind === "list" || /^\s+\S/.test(line) || kind === "paragraph");
      if (block.kind === kind || continuesList) {
        block.lines.push(line);
        continue;
      }
      flush();
    }
    block = { kind, lines: [line] };
  }
  flush();

  return sections.filter((s) => s.blocks.length > 0);
}

/**
 * Tách một khối dài hơn trần mà không cắt giữa dòng bảng hay giữa một mục danh sách.
 * `maxWords` là trần mỗi phần: `maxBlockWords` cho bảng, danh sách, code; `maxWords` cho đoạn văn và trích dẫn.
 */
function splitOversizedBlock(block: Block, maxWords: number): string[] {
  if (block.kind === "table") {
    const header = block.lines.slice(0, 2).filter((l) => TABLE_ROW.test(l));
    const hasHeader = header.length === 2 && /^\s*\|[\s:|-]+\|?\s*$/.test(header[1]!);
    const prefix = hasHeader ? header : [];
    const rows = block.lines.slice(prefix.length);
    return packUnits(rows, maxWords, prefix);
  }
  if (block.kind === "list") {
    const items: string[] = [];
    for (const line of block.lines) {
      if (LIST_ITEM.test(line) || items.length === 0) items.push(line);
      else items[items.length - 1] += `\n${line}`;
    }
    return packUnits(items, maxWords, []);
  }

  if (block.kind === "code") {
    // Tách theo dòng; mỗi phần có đủ dấu mở và đóng khối.
    const open = block.lines[0]!;
    const hasClose = block.lines.length > 1 && FENCE.test(block.lines[block.lines.length - 1]!);
    const close = hasClose ? block.lines[block.lines.length - 1]! : open.trim().slice(0, 3);
    const inner = block.lines.slice(1, hasClose ? -1 : undefined);
    return packUnits(inner, maxWords - wordCount(open) - wordCount(close), [], "\n").map(
      (piece) => `${open}\n${piece}\n${close}`,
    );
  }
  // Đoạn văn, trích dẫn: tách ở cuối câu.
  const sentences = blockText(block).split(/(?<=[.!?…:;])\s+/);
  return packUnits(sentences, maxWords, [], " ");
}

/** Xếp các đơn vị (dòng bảng, mục danh sách, câu) vào phần không quá trần; đơn vị riêng lẻ quá trần mới bị cắt theo từ. */
function packUnits(units: string[], maxWords: number, prefix: string[], joiner = "\n"): string[] {
  const prefixWords = wordCount(prefix.join("\n"));
  const limit = Math.max(1, maxWords - prefixWords);
  const pieces: string[] = [];
  let buf: string[] = [];
  let words = 0;
  const push = () => {
    if (buf.length > 0) pieces.push([...prefix, buf.join(joiner)].filter((x) => x.length > 0).join("\n"));
    buf = [];
    words = 0;
  };
  for (const unit of units) {
    const w = wordCount(unit);
    if (w > limit) {
      push();
      const ws = unit.trim().split(/\s+/);
      for (let i = 0; i < ws.length; i += limit) {
        buf = [ws.slice(i, i + limit).join(" ")];
        push();
      }
      continue;
    }
    if (buf.length > 0 && words + w > limit) push();
    buf.push(unit);
    words += w;
  }
  push();
  return pieces;
}

function sectionTitleOf(section: Section, documentTitle: string): string {
  if (section.h2 && section.h3) return `${section.h2} > ${section.h3}`;
  return section.h2 ?? section.h3 ?? documentTitle;
}

/** Gộp mục con quá ngắn với mục con kế tiếp cùng mục lớn (tên mục lấy theo mục lớn). */
function mergeShortSections(sections: Section[], limits: MarkdownChunkLimits): Section[] {
  const out: Section[] = [];
  for (const section of sections) {
    const prev = out[out.length - 1];
    const prevWords = prev ? wordCount(prev.blocks.map(blockText).join("\n\n")) : 0;
    const words = wordCount(section.blocks.map(blockText).join("\n\n"));
    if (
      prev &&
      prev.h2 !== null &&
      prev.h2 === section.h2 &&
      prevWords < limits.minWords &&
      prevWords + words <= limits.maxWords
    ) {
      out[out.length - 1] = {
        h2: prev.h2,
        h3: null,
        // Mục đã gộp có h3 = null nên tên mục con chỉ được chèn một lần.
        blocks: [...headingBlock(prev), ...prev.blocks, ...headingBlock(section), ...section.blocks],
      };
      continue;
    }
    out.push(section);
  }
  return out;
}

function headingBlock(section: Section): Block[] {
  return section.h3 ? [{ kind: "paragraph", lines: [section.h3] }] : [];
}

export function chunkMarkdown(
  markdown: string,
  documentTitle: string,
  limits: MarkdownChunkLimits = DEFAULT_MARKDOWN_CHUNK_LIMITS,
): MarkdownChunk[] {
  const sections = mergeShortSections(parseSections(markdown), limits);
  const result: MarkdownChunk[] = [];

  for (const section of sections) {
    const sectionTitle = sectionTitleOf(section, documentTitle);
    const header = `Bài: ${documentTitle} > Mục: ${sectionTitle}`;
    const emit = (body: string) => {
      if (body.trim().length > 0) result.push({ sectionTitle, content: `${header}\n\n${body.trim()}` });
    };

    // Chia đều mục dài để không sinh một đuôi vài chữ rời khỏi ngữ cảnh: mỗi phần nhắm khoảng `target` từ.
    const total = section.blocks.reduce((sum, b) => sum + Math.min(wordCount(blockText(b)), limits.maxWords), 0);
    const target = Math.ceil(total / Math.max(1, Math.ceil(total / limits.maxWords)));
    let buf: string[] = [];
    let words = 0;
    for (const block of section.blocks) {
      const text = blockText(block);
      const w = wordCount(text);
      const structured = block.kind === "table" || block.kind === "list" || block.kind === "code";
      // Bảng, danh sách, code chỉ tách khi vượt `maxBlockWords`; ngoài ra chúng đứng riêng một đoạn khi vượt `maxWords`.
      const splitLimit = structured ? limits.maxBlockWords : limits.maxWords;
      if (w > limits.maxWords) {
        if (buf.length > 0) emit(buf.join("\n\n"));
        buf = [];
        words = 0;
        if (w <= splitLimit) emit(text);
        else for (const piece of splitOversizedBlock(block, splitLimit)) emit(piece);
        continue;
      }
      if (buf.length > 0 && (words + w > limits.maxWords || words >= target)) {
        emit(buf.join("\n\n"));
        buf = [];
        words = 0;
      }
      buf.push(text);
      words += w;
    }
    if (buf.length > 0) emit(buf.join("\n\n"));
  }

  return result;
}
