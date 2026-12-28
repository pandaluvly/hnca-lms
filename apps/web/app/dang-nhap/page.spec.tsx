import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import LoginPage from "./page.js";
import { CHINH_SACH_CONG_BO } from "../chinh-sach-quyen-rieng-tu/cong-bo.js";

test("L1/L2: trang đăng nhập chung mọi vai — h1 'Đăng nhập', thẻ hẹp 358px và nút toàn chiều rộng", () => {
  render(<LoginPage />);

  assert.deepEqual(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent), ["Đăng nhập"]);
  assert.equal(screen.queryAllByRole("heading", { name: "Khu vực học viên" }).length, 0);
  assert.ok(screen.getByText("Học viên, giảng viên và quản trị dùng chung trang này."));
  assert.ok(screen.getByRole("button", { name: "Tiếp tục bằng Google" }));
  assert.ok(screen.getByText("Dùng đúng email đã đăng ký chương trình."));

  const card = screen.getByRole("heading", { level: 1 }).closest("[data-variant='thuong']");
  assert.ok(card !== null, "h1 phải nằm trong Card Thường");
  assert.match(card.className, /max-w-\[358px\]/);
  assert.match(screen.getByRole("button", { name: "Tiếp tục bằng Google" }).className, /w-full/);
});

test("§4: logo, h1, câu giới thiệu, nút Google, ghi chú email và link chính sách đều nằm trong một thẻ", () => {
  render(<LoginPage />);
  try {
    const card = screen.getByRole("heading", { level: 1 }).closest(".bg-card");
    assert.ok(card !== null, "h1 phải nằm trong ô bg-card");
    assert.equal(screen.getByRole("main").querySelectorAll(".bg-card").length, 1, "đúng một thẻ");
    for (const trongThe of [
      screen.getByRole("img", { name: "Hưng Nghiệp Cùng AI" }),
      screen.getByText("Học viên, giảng viên và quản trị dùng chung trang này."),
      screen.getByRole("button", { name: "Tiếp tục bằng Google" }),
      screen.getByText("Dùng đúng email đã đăng ký chương trình."),
    ]) {
      assert.ok(card.contains(trongThe), trongThe.textContent ?? "logo");
    }
    const link = screen.queryByRole("link", { name: "Chính sách quyền riêng tư" });
    if (link !== null) assert.ok(card.contains(link));
    assert.equal(card.getAttribute("data-variant"), "thuong");
  } finally {
    cleanup();
  }
});

const GOOGLE_FILLS = ["#4285F4", "#34A853", "#FBBC05", "#EA4335"];

function googleSvgFills(button: HTMLElement): string[] {
  const svgs = button.querySelectorAll("svg[aria-hidden='true']");
  assert.equal(svgs.length, 1, "nút Google có đúng 1 svg aria-hidden");
  return [...svgs[0]!.querySelectorAll("path")].map((p) => p.getAttribute("fill") ?? "").sort();
}

test("W1: nút Google có logo G bốn màu chuẩn, kiểu sáng (nền trắng, viền xám), không dùng nền primary", () => {
  render(<LoginPage />);
  const button = screen.getByRole("button", { name: "Tiếp tục bằng Google" });

  assert.deepEqual(googleSvgFills(button), [...GOOGLE_FILLS].sort());
  assert.equal(button.querySelector("svg")?.getAttribute("width"), "20");
  assert.doesNotMatch(button.className, /bg-primary/);
  assert.match(button.className, /bg-google-surface/);
  assert.match(button.className, /border-google-stroke/);
  assert.match(button.className, /text-google-ink/);
  assert.match(button.className, /(?<=^|\s)min-h-\[var\(--hnca-control-md\)\](?=\s|$)/, "nút Google cao 48px theo Figma");
  assert.doesNotMatch(button.className, /min-h-\[var\(--hnca-control-lg\)\]/);
  assert.ok(button.firstElementChild?.tagName.toLowerCase() === "svg", "logo đứng bên trái chữ");
});

test("W1: đang chuyển tới Google vẫn giữ logo", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch;
    render(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tiếp tục bằng Google" }));
    const busy = await screen.findByRole("button", { name: "Đang chuyển tới Google…" });
    assert.deepEqual(googleSvgFills(busy), [...GOOGLE_FILLS].sort());
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("L1: logo truyền tên chương trình cho trình đọc màn hình", () => {
  render(<LoginPage />);
  const logos = screen.getAllByRole("img", { name: "Hưng Nghiệp Cùng AI" });
  assert.equal(logos.length, 1);
  assert.equal(logos[0]?.getAttribute("src"), "/brand/ngang-mau.svg");
});

test("L1: năm nội dung đăng nhập xuất hiện từ trên xuống dưới", () => {
  render(<LoginPage />);

  const elements = [
    screen.getByRole("img", { name: "Hưng Nghiệp Cùng AI" }),
    screen.getByRole("heading", { name: "Đăng nhập" }),
    screen.getByText("Học viên, giảng viên và quản trị dùng chung trang này."),
    screen.getByRole("button", { name: "Tiếp tục bằng Google" }),
    screen.getByText("Dùng đúng email đã đăng ký chương trình."),
  ];

  for (let index = 0; index < elements.length - 1; index += 1) {
    const current = elements[index]!;
    const next = elements[index + 1]!;
    assert.ok(current.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
  }
});

test("L1: bấm nút gọi đúng một yêu cầu đăng nhập", async () => {
  let calls = 0;
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (() => {
      calls += 1;
      return new Promise<Response>(() => {});
    }) as typeof fetch;

    render(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tiếp tục bằng Google" }));

    await waitFor(() => assert.equal(calls, 1));
    assert.ok(screen.getByRole("button", { name: "Đang chuyển tới Google…" }));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("L3: lỗi đăng nhập vẫn hiện ErrorState", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => {
      throw new Error("Không thể kết nối.");
    }) as typeof fetch;

    render(<LoginPage />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tiếp tục bằng Google" }));
    });

    await waitFor(() => assert.ok(screen.getByRole("alert").textContent?.includes("Không thể kết nối.")));
    const card = screen.getByRole("heading", { level: 1 }).closest(".bg-card");
    assert.ok(card?.contains(screen.getByRole("alert")), "khối lỗi nằm trong thẻ");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

async function callbackFor(search: string): Promise<unknown> {
  const originalFetch = globalThis.fetch;
  const bodies: unknown[] = [];
  window.history.replaceState(null, "", `/dang-nhap${search}`);
  try {
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
      return new Promise<Response>(() => {});
    }) as typeof fetch;
    const { unmount } = render(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tiếp tục bằng Google" }));
    await waitFor(() => assert.equal(bodies.length, 1));
    unmount();
    return (bodies[0] as { callbackURL?: unknown }).callbackURL;
  } finally {
    globalThis.fetch = originalFetch;
    window.history.replaceState(null, "", "/");
  }
}

test("?next= hợp lệ ⇒ đăng nhập xong quay lại đúng trang đó", async () => {
  assert.equal(await callbackFor(`?next=${encodeURIComponent("/lop-cua-toi/9")}`), "/lop-cua-toi/9");
});

test("?next= trỏ ra ngoài origin ⇒ callbackURL về '/'", async () => {
  for (const raw of ["//evil.com", "https://evil.com/x", "/\\evil.com", "\\\\evil.com", "/\t/evil.com"]) {
    assert.equal(await callbackFor(`?next=${encodeURIComponent(raw)}`), "/", raw);
  }
});

test("?next= javascript:, xuống dòng thật, /%5C trong URL ⇒ callbackURL về '/'", async () => {
  assert.equal(await callbackFor(`?next=${encodeURIComponent("javascript:alert(1)")}`), "/");
  assert.equal(await callbackFor(`?next=${encodeURIComponent("/\n/evil.com")}`), "/");
  // Đúng dạng kẻ tấn công gõ vào URL: `%5C` được URLSearchParams giải thành `\`.
  assert.equal(await callbackFor("?next=/%5Cevil.com"), "/");
});

test("?next=%252F%252Fevil.com (mã hoá kép) ⇒ callbackURL không bắt đầu bằng //", async () => {
  const cb = await callbackFor("?next=%252F%252Fevil.com");
  assert.equal(typeof cb, "string");
  assert.ok(!(cb as string).startsWith("//"), String(cb));
  assert.equal(cb, "/");
});

test("link chính sách quyền riêng tư chỉ hiện khi chính sách đã công bố", () => {
  render(<LoginPage />);
  try {
    const link = screen.queryByRole("link", { name: "Chính sách quyền riêng tư" });
    if (CHINH_SACH_CONG_BO) {
      assert.ok(link !== null);
      assert.equal(link?.getAttribute("href"), "/chinh-sach-quyen-rieng-tu");
      assert.match(link?.className ?? "", /min-h-11/);
    } else {
      assert.ok(link === null, "chưa công bố mà vẫn có link");
    }
  } finally {
    cleanup();
  }
});

test("hộp 'Không vào được?' dưới nút đăng nhập: đúng câu chữ, số Zalo là link mở tab mới, nằm trong thẻ đăng nhập", () => {
  render(<LoginPage />);
  try {
    const tieuDe = screen.getByText("Không vào được?");
    const hop = tieuDe.parentElement!;
    assert.equal(hop.textContent, "Không vào được?Nhắn Zalo 0900 000 000, gửi kèm email đã đăng ký để được kiểm tra.");
    const link = screen.getByRole("link", { name: "0900 000 000" });
    assert.equal(link.getAttribute("href"), "https://zalo.me/0900000000");
    assert.equal(link.getAttribute("target"), "_blank");
    assert.equal(link.getAttribute("rel"), "noopener noreferrer");
    assert.doesNotMatch(link.className, /min-h-|inline-flex|\bflex\b|\bblock\b|\bp[xy]?-\d/, "link nằm trong dòng chữ, không tạo vùng cao 44px làm giãn dòng (WCAG 2.5.8: link trong câu được miễn)");
    assert.match(link.className, /\bfont-medium\b/);
    assert.match(link.className, /\btext-primary\b/);
    assert.match(link.className, /\bunderline\b/);
    assert.equal(link.parentElement?.tagName, "P", "link là con trực tiếp của đoạn chữ (nằm trong dòng)");
    assert.ok(hop.contains(link));
    const nut = screen.getByRole("button", { name: "Tiếp tục bằng Google" });
    assert.ok(nut.compareDocumentPosition(hop) & Node.DOCUMENT_POSITION_FOLLOWING, "hộp đứng dưới nút đăng nhập");
    assert.ok(screen.getByRole("heading", { level: 1 }).closest(".bg-card")?.contains(hop), "hộp nằm trong thẻ đăng nhập");
    assert.match(hop.className, /\brounded-\[var\(--radius\)\]/);
    assert.match(hop.className, /\bbg-background\b/);
    assert.match(hop.className, /\bp-4\b/);
    const ghiChuEmail = screen.getByText("Dùng đúng email đã đăng ký chương trình.");
    assert.ok(ghiChuEmail.compareDocumentPosition(hop) & Node.DOCUMENT_POSITION_FOLLOWING, "hộp đứng sau dòng 'Dùng đúng email…'");
    const chinhSach = screen.queryByRole("link", { name: "Chính sách quyền riêng tư" });
    if (chinhSach !== null) {
      assert.ok(hop.compareDocumentPosition(chinhSach) & Node.DOCUMENT_POSITION_FOLLOWING, "hộp đứng trước link chính sách");
    }
  } finally {
    cleanup();
  }
});

test("đăng nhập lỗi: thông báo lỗi hiện thêm, hộp 'Không vào được?' vẫn còn để người dùng có đường nhờ giúp", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(null, { status: 500 })) as typeof fetch;
    render(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tiếp tục bằng Google" }));
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.ok(screen.getByText("Không vào được?"));
    assert.equal(screen.getByRole("link", { name: "0900 000 000" }).getAttribute("href"), "https://zalo.me/0900000000");
  } finally {
    globalThis.fetch = originalFetch;
    cleanup();
  }
});
