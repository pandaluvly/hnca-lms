import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../test/kit.js";
import ProfilePage from "./page.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const PROFILE = {
  id: 1,
  email: "hocvien@example.test",
  ho_ten: "Panda",
  avatar_url: null,
  sdt: "0900 000 880",
  danh_xung: null,
  roles: ["student"],
};

type PatchBody = { sdt: string | null; danh_xung: "anh" | "chi" | null };

function stubProfile(
  patch: (body: PatchBody) => Response,
  opts: { zaloLink?: { zalo_user_id: string; linked_at: string; linked_via: string } | null; zaloUnlink?: () => Response } = {},
) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/v1/me" && method === "GET") return json({ success: true, data: PROFILE });
    if (url === "/v1/me" && method === "PATCH") return patch(JSON.parse(String(init!.body)) as PatchBody);
    if (url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    if (url === "/v1/me/zalo-link" && method === "GET") return json({ success: true, data: opts.zaloLink ?? null });
    if (url === "/v1/me/zalo-link" && method === "DELETE") return (opts.zaloUnlink ?? (() => json({ success: true, data: { unlinked: true } })))();
    return json({ success: true, data: null });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function renderPage() {
  await act(async () => {
    renderInShell(<ProfilePage />);
  });
  return screen.findByLabelText("Số điện thoại");
}

test("409 SDT_TAKEN hiện câu riêng, không phải lỗi chung", async () => {
  const restore = stubProfile(() =>
    json({ success: false, error: { code: "SDT_TAKEN", message: "taken", details: null, correlation_id: "c" } }, 409),
  );
  try {
    await renderPage();
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu hồ sơ" }));
    });
    await waitFor(() => assert.equal(screen.getByRole("alert").textContent, "Số điện thoại này đã được một tài khoản khác dùng. Nếu đây là số của anh/chị, hãy liên hệ ban tổ chức."));
  } finally {
    restore();
    cleanup();
  }
});

test("ô SĐT trống gửi { sdt: null, danh_xung: null }", async () => {
  let body: PatchBody | null = null;
  const restore = stubProfile((sent) => {
    body = sent;
    return json({ success: true, data: { ...PROFILE, sdt: null } });
  });
  try {
    const input = await renderPage();
    await act(async () => {
      await userEvent.clear(input);
      await userEvent.click(screen.getByRole("button", { name: "Lưu hồ sơ" }));
    });
    await waitFor(() => assert.deepEqual(body, { sdt: null, danh_xung: null }));
  } finally {
    restore();
    cleanup();
  }
});

test("lưu xong hiện số server trả, không giữ giá trị đang gõ", async () => {
  const restore = stubProfile(() => json({ success: true, data: { ...PROFILE, sdt: "+84900000880" } }));
  try {
    const input = await renderPage();
    await act(async () => {
      await userEvent.clear(input);
      await userEvent.type(input, "0900000880");
      await userEvent.click(screen.getByRole("button", { name: "Lưu hồ sơ" }));
    });
    await waitFor(() => assert.equal((screen.getByLabelText("Số điện thoại") as HTMLInputElement).value, "+84900000880"));
  } finally {
    restore();
    cleanup();
  }
});

test("chọn Chị rồi lưu gửi danh_xung: chi, và tải lại thì thấy Chị được chọn", async () => {
  let saved: PatchBody | null = null;
  let stored: "anh" | "chi" | null = null;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/v1/me" && method === "GET") return json({ success: true, data: { ...PROFILE, danh_xung: stored } });
    if (url === "/v1/me" && method === "PATCH") {
      saved = JSON.parse(String(init!.body)) as PatchBody;
      stored = saved.danh_xung;
      return json({ success: true, data: { ...PROFILE, danh_xung: stored } });
    }
    if (url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    if (url === "/v1/me/zalo-link") return json({ success: true, data: null });
    return json({ success: true, data: null });
  }) as typeof fetch;
  try {
    await renderPage();
    assert.equal((screen.getByRole("radio", { name: "Chưa chọn" }) as HTMLInputElement).checked, true);
    await act(async () => {
      await userEvent.click(screen.getByRole("radio", { name: "Chị" }));
      await userEvent.click(screen.getByRole("button", { name: "Lưu hồ sơ" }));
    });
    await waitFor(() => assert.equal(saved?.danh_xung, "chi"));
    cleanup();

    await renderPage();
    await waitFor(() => assert.equal((screen.getByRole("radio", { name: "Chị" }) as HTMLInputElement).checked, true));
    assert.equal((screen.getByRole("radio", { name: "Anh" }) as HTMLInputElement).checked, false);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("mục Zalo: chưa liên kết ⇒ chip 'Chưa liên kết' + câu hướng dẫn đúng chữ, không có nút gỡ", async () => {
  const restore = stubProfile(() => json({ success: true, data: PROFILE }), { zaloLink: null });
  try {
    await renderPage();
    const the = (await waitFor(() => screen.getByRole("heading", { level: 2, name: "Zalo" }))).closest("section")!;
    assert.equal(within(the).getByText("Chưa liên kết").textContent, "Chưa liên kết");
    assert.ok(
      within(the).getByText(
        "Để hỏi Bé Thông và nhận nhắc lịch qua Zalo: mở Zalo OA của HNCA, nhắn số điện thoại đã đăng ký học. Liên kết xong, trạng thái ở đây đổi thành “Đã liên kết”.",
      ),
    );
    assert.ok(within(the).queryByRole("button", { name: /Gỡ liên kết/ }) === null, "chưa liên kết thì không có nút gỡ");
  } finally {
    restore();
    cleanup();
  }
});

test("mục Zalo: đã liên kết ⇒ chip 'Đã liên kết', KHÔNG hiện mã Zalo thô; bấm Gỡ liên kết gọi DELETE", async () => {
  let daGoi = false;
  const restore = stubProfile(() => json({ success: true, data: PROFILE }), {
    zaloLink: { zalo_user_id: "zalo-hoso-test", linked_at: "2026-09-22T00:00:00.000Z", linked_via: "auto_phone" },
    zaloUnlink: () => {
      daGoi = true;
      return json({ success: true, data: { unlinked: true } });
    },
  });
  try {
    await renderPage();
    const the = (await waitFor(() => screen.getByRole("heading", { level: 2, name: "Zalo" }))).closest("section")!;
    await waitFor(() => assert.ok(within(the).getByText("Đã liên kết")));
    assert.doesNotMatch(document.body.textContent ?? "", /zalo-hoso-test/, "mã Zalo thô không được hiện");
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Gỡ liên kết" }));
    });
    assert.equal(daGoi, true);
  } finally {
    restore();
    cleanup();
  }
});

test("mục Zalo: gỡ khi đã gỡ từ trước (404 ZALO_LINK_NOT_FOUND) ⇒ hiện câu riêng", async () => {
  const restore = stubProfile(() => json({ success: true, data: PROFILE }), {
    zaloLink: { zalo_user_id: "zalo-hoso-test-2", linked_at: "2026-09-22T00:00:00.000Z", linked_via: "auto_phone" },
    zaloUnlink: () =>
      json({ success: false, error: { code: "ZALO_LINK_NOT_FOUND", message: "…", details: null, correlation_id: "c" } }, 404),
  });
  try {
    await renderPage();
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Gỡ liên kết" })));
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Gỡ liên kết" }));
    });
    await waitFor(() => assert.ok(screen.getByText(/vừa được gỡ ở nơi khác/)));
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang: h1 'Hồ sơ' trong một thẻ, không icon; mọi khối của màn là thẻ", async () => {
  const restore = stubProfile(() => json({ success: true, data: PROFILE }));
  try {
    await renderPage();
    const h1 = screen.getByRole("heading", { level: 1, name: "Hồ sơ" });
    assert.equal(h1.querySelectorAll("svg").length, 0, "Thẻ đầu trang không icon cạnh tiêu đề");
    assert.equal(h1.closest("[data-variant]")?.getAttribute("data-variant"), "thuong");
    const main = screen.getByRole("main");
    assert.ok(Array.from(main.children).every((c) => c.getAttribute("data-variant") !== null), "mỗi con trực tiếp của main là một Card");
    assert.deepEqual(Array.from(main.querySelectorAll("h1, h2")).map((h) => h.textContent), ["Hồ sơ", "Thông tin cá nhân", "Zalo"]);
  } finally {
    restore();
    cleanup();
  }
});

test("ô SĐT: placeholder và câu dưới ô đúng chữ, câu dưới ô gắn aria-describedby", async () => {
  const restore = stubProfile(() => json({ success: true, data: { ...PROFILE, sdt: null } }));
  try {
    const input = (await renderPage()) as HTMLInputElement;
    assert.equal(input.placeholder, "VD: 0912 345 678");
    const ghiChu = screen.getByText("Dùng để liên kết Zalo với tài khoản học (xem thẻ Zalo).");
    assert.equal(input.getAttribute("aria-describedby"), ghiChu.id);
  } finally {
    restore();
    cleanup();
  }
});

test("nút 'Lưu hồ sơ': Primary, cao 52, full width trên mobile và ôm chữ từ sm", async () => {
  const restore = stubProfile(() => json({ success: true, data: PROFILE }));
  try {
    await renderPage();
    const nut = screen.getByRole("button", { name: "Lưu hồ sơ" });
    for (const cls of ["min-h-[var(--hnca-control-lg)]", "w-full", "sm:w-auto", "sm:self-start", "bg-primary"]) assert.ok(nut.classList.contains(cls), `thiếu ${cls}`);
  } finally {
    restore();
    cleanup();
  }
});

test("danh xưng: radio mặc định ẩn, nhãn là ô bấm theo màu nhận diện; bấm chữ chọn được, bàn phím vẫn vào radio thật", async () => {
  const restore = stubProfile(() => json({ success: true, data: PROFILE }));
  try {
    await renderPage();
    for (const name of ["Anh", "Chị", "Chưa chọn"]) {
      const radio = screen.getByRole("radio", { name }) as HTMLInputElement;
      assert.match(radio.className, /\bsr-only\b/, `${name}: radio trình duyệt ẩn`);
      const o = radio.nextElementSibling as HTMLElement;
      assert.equal(o.textContent?.trim(), name);
      assert.match(o.className, /peer-focus-visible:ring-2/);
      assert.match(o.className, /\bmin-h-11\b/);
    }
    await act(async () => {
      await userEvent.click(screen.getByText("Anh"));
    });
    assert.equal((screen.getByRole("radio", { name: "Anh" }) as HTMLInputElement).checked, true);
  } finally {
    restore();
    cleanup();
  }
});

test("ô số điện thoại không kéo hết bề ngang từ sm", async () => {
  const restore = stubProfile(() => json({ success: true, data: PROFILE }));
  try {
    const input = await renderPage();
    assert.match(input.className, /\bsm:max-w-\[20rem\]/);
    assert.match(input.className, /\bw-full\b/);
  } finally {
    restore();
    cleanup();
  }
});

test("danh xưng: ba ô bằng nhau một hàng; ô đang chọn có nền primary-fill + viền + chữ primary, hai ô kia thì không", async () => {
  const restore = stubProfile(() => json({ success: true, data: PROFILE }));
  try {
    await renderPage();
    const o = (name: string) => screen.getByRole("radio", { name }).nextElementSibling as HTMLElement;
    await act(async () => {
      await userEvent.click(screen.getByText("Chị"));
    });
    for (const cls of ["bg-primary-fill", "border-primary", "text-primary"]) assert.ok(o("Chị").classList.contains(cls), `ô đang chọn thiếu ${cls}`);
    for (const ten of ["Anh", "Chưa chọn"]) {
      for (const cls of ["bg-primary-fill", "border-primary", "text-primary"]) assert.ok(!o(ten).classList.contains(cls), `${ten} không được có ${cls}`);
    }
    const hang = screen.getByRole("radio", { name: "Anh" }).closest("div")!;
    assert.match(hang.className, /\bgrid-cols-3\b/, "ba ô bằng nhau một hàng");
    await act(async () => {
      await userEvent.click(screen.getByText("Anh"));
    });
    assert.ok(o("Anh").classList.contains("bg-primary-fill"), "chọn Anh ⇒ ô Anh sáng");
    assert.ok(!o("Chị").classList.contains("bg-primary-fill"), "Chị hết sáng");
  } finally {
    restore();
    cleanup();
  }
});
