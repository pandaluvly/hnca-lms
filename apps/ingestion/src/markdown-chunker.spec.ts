import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chunkMarkdown } from "./markdown-chunker.js";

const TITLE = "Đặt tên file";

function words(n: number, word = "chữ"): string {
  return Array.from({ length: n }, () => word).join(" ");
}

function body(content: string): string {
  return content.slice(content.indexOf("\n\n") + 2);
}

describe("chunkMarkdown — cắt theo mục", () => {
  it("mỗi ## là một đoạn; ### ghi tên dạng 'Mục lớn > Mục con'; dòng đầu là Bài > Mục", () => {
    const md = [
      "# Đặt tên file",
      "",
      "## Luật đặt tên",
      "",
      words(90),
      "",
      "### Viết hoa loại tài liệu",
      "",
      words(90),
      "",
      "## Lưu phiên bản",
      "",
      "Tăng số phiên bản.",
    ].join("\n");

    const chunks = chunkMarkdown(md, TITLE);

    assert.deepEqual(
      chunks.map((c) => c.sectionTitle),
      ["Luật đặt tên", "Luật đặt tên > Viết hoa loại tài liệu", "Lưu phiên bản"],
    );
    assert.equal(chunks[1]!.content.split("\n")[0], "Bài: Đặt tên file > Mục: Luật đặt tên > Viết hoa loại tài liệu");
    assert.ok(!chunks.some((c) => c.content.includes("# Đặt tên file")), "dòng # tên bài không lọt vào đoạn");
  });

  it("dấu # trong tên mục giữ nguyên; dấu # đóng sau dấu cách bị bỏ; tiêu đề rỗng không tạo mục", () => {
    const chunks = chunkMarkdown("## Học C#\n\nNội dung.\n\n## Mục đóng ##\n\nB.\n\n## \n\nC.", TITLE);
    assert.deepEqual(
      chunks.map((c) => c.sectionTitle),
      ["Học C#", "Mục đóng"],
    );
    assert.equal(body(chunks[1]!.content), "B.\n\nC.");
  });

  it("phần trước ## đầu tiên mang tên bài làm tên mục", () => {
    const chunks = chunkMarkdown("# X\n\nMở đầu bài.\n\n## Mục A\n\nNội dung A.", TITLE);
    assert.equal(chunks[0]!.sectionTitle, TITLE);
    assert.equal(body(chunks[0]!.content), "Mở đầu bài.");
  });

  it("mục con quá ngắn gộp với mục con kế tiếp cùng mục lớn, giữ tên mục con làm dòng chữ", () => {
    const md = "## Các bước\n\n### Bước 1\n\nMở Drive.\n\n### Bước 2\n\nTạo thư mục.";
    const chunks = chunkMarkdown(md, TITLE);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]!.sectionTitle, "Các bước");
    assert.match(chunks[0]!.content, /Bước 1\n\nMở Drive\.\n\nBước 2\n\nTạo thư mục\./);
  });

  it("không gộp mục ngắn sang mục lớn khác", () => {
    const chunks = chunkMarkdown("## A\n\nNgắn.\n\n## B\n\nCũng ngắn.", TITLE);
    assert.deepEqual(
      chunks.map((c) => c.sectionTitle),
      ["A", "B"],
    );
  });

  it("mục dài cắt ở ranh giới khối, mỗi phần vẫn mang dòng Bài > Mục và không quá trần", () => {
    const md = ["## Dài", "", words(300, "một"), "", words(300, "hai"), "", words(300, "ba")].join("\n");
    const chunks = chunkMarkdown(md, TITLE, { minWords: 80, maxWords: 500, maxBlockWords: 2000 });
    assert.equal(chunks.length, 3);
    for (const c of chunks) {
      assert.ok(c.content.startsWith("Bài: Đặt tên file > Mục: Dài\n\n"));
      assert.ok(body(c.content).split(/\s+/).length <= 500);
    }
    assert.ok(body(chunks[0]!.content).startsWith("một"));
    assert.ok(body(chunks[1]!.content).startsWith("hai"), "đoạn sau bắt đầu ở đầu khối, không giữa câu");
  });
});

describe("chunkMarkdown — giữ nguyên khối", () => {
  it("bảng vừa trần thì nằm trọn một đoạn", () => {
    const table = ["| Loại | Ví dụ |", "|---|---|", "| QUYTRINH | quy trình |", "| BANGGIA | bảng giá |"].join("\n");
    const md = `## Loại tài liệu\n\n${words(450)}\n\n${table}`;
    const chunks = chunkMarkdown(md, TITLE, { minWords: 80, maxWords: 500, maxBlockWords: 2000 });
    const withTable = chunks.filter((c) => c.content.includes("| Loại | Ví dụ |"));
    assert.equal(withTable.length, 1);
    assert.ok(withTable[0]!.content.includes("| BANGGIA | bảng giá |"), "bảng không bị cắt ngang");
  });

  it("bảng vượt trần khối tách theo dòng, mỗi phần lặp lại dòng tiêu đề bảng", () => {
    const rows = Array.from({ length: 40 }, (_, i) => `| dòng ${i} | ${words(20)} |`);
    const md = ["## Bảng lớn", "", "| Cột A | Cột B |", "|---|---|", ...rows].join("\n");
    const chunks = chunkMarkdown(md, TITLE, { minWords: 80, maxWords: 300, maxBlockWords: 300 });
    assert.ok(chunks.length > 1);
    for (const c of chunks) {
      const lines = body(c.content).split("\n");
      assert.equal(lines[0], "| Cột A | Cột B |");
      assert.equal(lines[1], "|---|---|");
      assert.ok(lines.slice(2).every((l) => /^\| dòng \d+ \|/.test(l)), "không có dòng bảng bị cắt dở");
    }
    const all = chunks.flatMap((c) => body(c.content).split("\n").slice(2));
    assert.equal(all.length, 40, "không mất dòng nào");
  });

  it("danh sách đánh số (kể cả có dòng trống giữa các mục) giữ chung một khối", () => {
    const md = "## Các bước\n\n1. Mở Drive.\n\n2. Tạo thư mục.\n   Đặt tên theo luật.\n3. Chia sẻ.\n\nSau đó báo nhóm.";
    const [chunk] = chunkMarkdown(md, TITLE);
    assert.match(body(chunk!.content), /^1\. Mở Drive\.\n2\. Tạo thư mục\.\n {3}Đặt tên theo luật\.\n3\. Chia sẻ\.\n\nSau đó báo nhóm\.$/);
  });

  it("danh sách vượt trần khối tách giữa các mục, không cắt giữa một mục", () => {
    const items = Array.from({ length: 30 }, (_, i) => `- mục ${i} ${words(25)}`);
    const chunks = chunkMarkdown(`## Danh sách\n\n${items.join("\n")}`, TITLE, { minWords: 80, maxWords: 200, maxBlockWords: 200 });
    assert.ok(chunks.length > 1);
    for (const c of chunks) {
      assert.ok(body(c.content).split("\n").every((l) => /^- mục \d+ /.test(l)));
    }
  });

  it("khối code giữ nguyên, kể cả dòng # bên trong không bị coi là tiêu đề", () => {
    const md = "## Lệnh\n\n```bash\n# sao lưu\npg_dump db > a.sql\n```\n\nChạy mỗi đêm.";
    const chunks = chunkMarkdown(md, TITLE);
    assert.equal(chunks.length, 1);
    assert.ok(chunks[0]!.content.includes("```bash\n# sao lưu\npg_dump db > a.sql\n```"));
  });

  it("khối code vượt trần khối (trần hạ thấp) tách theo dòng, mỗi phần có đủ dấu mở và đóng khối", () => {
    const lines = Array.from({ length: 60 }, (_, i) => `echo dòng ${i} ${words(8, "x")}`);
    const md = ["## Script", "", "```bash", ...lines, "```"].join("\n");
    const chunks = chunkMarkdown(md, TITLE, { minWords: 80, maxWords: 200, maxBlockWords: 200 });
    assert.ok(chunks.length > 1);
    for (const c of chunks) {
      const b = body(c.content).split("\n");
      assert.equal(b[0], "```bash");
      assert.equal(b[b.length - 1], "```");
      assert.ok(b.slice(1, -1).every((l) => /^echo dòng \d+ /.test(l)), "không dòng lệnh nào bị cắt dở");
    }
  });

  it("đoạn văn quá dài tách ở cuối câu", () => {
    const sentence = `${words(40)}.`;
    const md = `## Dài\n\n${Array.from({ length: 20 }, () => sentence).join(" ")}`;
    const chunks = chunkMarkdown(md, TITLE, { minWords: 80, maxWords: 200, maxBlockWords: 200 });
    assert.ok(chunks.length > 1);
    for (const c of chunks) assert.ok(body(c.content).endsWith("."), "mỗi phần kết thúc trọn câu");
  });

  it("bảng 700 từ (quá trần 500 của văn xuôi) nằm trọn một đoạn", () => {
    const rows = Array.from({ length: 34 }, (_, i) => `| dòng ${i} | ${words(18)} |`);
    const table = ["| Cột A | Cột B |", "|---|---|", ...rows].join("\n");
    const md = `## Bảng\n\n${table}`;
    const chunks = chunkMarkdown(md, TITLE);
    assert.ok(body(chunks[0]!.content).split(/\s+/).length > 600, "bảng đủ lớn để vượt trần 500");
    assert.equal(chunks.length, 1);
    assert.equal(body(chunks[0]!.content), table);
  });

  it("khối code 520 từ nằm trọn một đoạn", () => {
    const lines = Array.from({ length: 52 }, (_, i) => `echo ${i} ${words(8, "x")}`);
    const code = ["```text", ...lines, "```"].join("\n");
    const chunks = chunkMarkdown(`## Mẫu\n\n${code}`, TITLE);
    assert.equal(chunks.length, 1);
    assert.equal(body(chunks[0]!.content), code);
  });

  it("danh sách 700 từ nằm trọn một đoạn", () => {
    const list = Array.from({ length: 28 }, (_, i) => `- mục ${i} ${words(23)}`).join("\n");
    const chunks = chunkMarkdown(`## Danh sách\n\n${list}`, TITLE);
    assert.equal(chunks.length, 1);
    assert.equal(body(chunks[0]!.content), list);
  });

  it("bảng 2100 từ tách theo dòng, phần sau lặp lại hai dòng đầu bảng", () => {
    const rows = Array.from({ length: 105 }, (_, i) => `| dòng ${i} | ${words(18)} |`);
    const md = ["## Bảng rất lớn", "", "| Cột A | Cột B |", "|---|---|", ...rows].join("\n");
    const chunks = chunkMarkdown(md, TITLE);
    assert.ok(chunks.length >= 2);
    for (const c of chunks) {
      const lines = body(c.content).split("\n");
      assert.equal(lines[0], "| Cột A | Cột B |");
      assert.equal(lines[1], "|---|---|");
      assert.ok(lines.slice(2).every((l) => /^\| dòng \d+ \|/.test(l)), "không có dòng bảng bị cắt dở");
      assert.ok(body(c.content).split(/\s+/).length <= 2000);
    }
    assert.equal(chunks.flatMap((c) => body(c.content).split("\n").slice(2)).length, 105, "không mất dòng nào");
  });

  it("khối code vượt trần khối tách theo dòng, mỗi phần mở và đóng lại rào", () => {
    const lines = Array.from({ length: 250 }, (_, i) => `echo ${i} ${words(8, "x")}`);
    const chunks = chunkMarkdown(["## Script dài", "", "```bash", ...lines, "```"].join("\n"), TITLE);
    assert.ok(chunks.length >= 2);
    for (const c of chunks) {
      const b = body(c.content).split("\n");
      assert.equal(b[0], "```bash");
      assert.equal(b[b.length - 1], "```");
    }
  });

  it("đoạn văn 900 từ vẫn tách ở cuối câu với trần mặc định", () => {
    const sentence = `${words(29)}.`;
    const md = `## Dài\n\n${Array.from({ length: 30 }, () => sentence).join(" ")}`;
    const chunks = chunkMarkdown(md, TITLE);
    assert.ok(chunks.length >= 2);
    for (const c of chunks) {
      assert.ok(body(c.content).endsWith("."), "mỗi phần kết thúc trọn câu");
      assert.ok(body(c.content).split(/\s+/).length <= 500);
    }
  });

  it("trích dẫn nhiều dòng giữ chung một khối", () => {
    const md = "## Chuyện thật\n\n> Anh Khang (Panda) kể:\n> mình từng quên lưu bản cũ.";
    const [chunk] = chunkMarkdown(md, TITLE);
    assert.equal(body(chunk!.content), "> Anh Khang (Panda) kể:\n> mình từng quên lưu bản cũ.");
  });
});

describe("chunkMarkdown — sơ đồ và ảnh", () => {
  it("bỏ khối mermaid, giữ dòng 'Sơ đồ: ...'", () => {
    const md = "## Luồng\n\n```mermaid\nflowchart LR\nA-->B\n```\n\nSơ đồ: khách đặt bánh rồi tiệm xác nhận.";
    const [chunk] = chunkMarkdown(md, TITLE);
    assert.ok(!chunk!.content.includes("flowchart"));
    assert.ok(!chunk!.content.includes("```"));
    assert.equal(body(chunk!.content), "Sơ đồ: khách đặt bánh rồi tiệm xác nhận.");
  });

  it("ảnh thay bằng chú thích; ảnh không chú thích bị bỏ", () => {
    const md = "## Hình\n\n![Cây thư mục Drive của tiệm](hinh/N6-1.svg)\n\n![](hinh/x.svg)\n\nXem hình trên.";
    const [chunk] = chunkMarkdown(md, TITLE);
    assert.equal(body(chunk!.content), "(Hình: Cây thư mục Drive của tiệm)\n\nXem hình trên.");
  });

  it("bài chỉ có tiêu đề hoặc rỗng ⇒ không có đoạn nào", () => {
    assert.deepEqual(chunkMarkdown("# Chỉ có tên\n\n## Mục trống\n", TITLE), []);
    assert.deepEqual(chunkMarkdown("   \n", TITLE), []);
  });
});
