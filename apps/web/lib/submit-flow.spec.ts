/**
 * `submitAssignmentFlow` (DR D5, Plan B Task 3) — khoá CHỐT DUY NHẤT của file: PUT lên kho lưu trữ
 * hỏng thì DỪNG, tuyệt đối không gọi `submitAssignment`.
 *
 * Acceptance row Task 3 "Upload hỏng thì không nộp bài" — counterexample plan nêu đích danh: "Gọi
 * POST submissions trong `finally`". Test dưới đây ĐẾM số lần `submitAssignment` được gọi, không
 * chỉ nhìn lỗi ném ra — một bản mutant đưa lời gọi `submitAssignment` vào `finally` (thay vì sau
 * dòng `throw`) vẫn ném đúng `UploadFailedError` (vì bản thân `throw` không đổi), nhưng
 * `submitAssignment` sẽ CHẠY thêm một lần — chỉ đếm số lần gọi mới bắt được.
 *
 * Review remediation B-T3 (findings, tất cả canh ở đây trừ finding cuối — `key` DOM ở
 * `AssignmentSection.spec.tsx`):
 *  - PUT thiếu `credentials: "omit"` / lệch `Content-Type` so với `mime_type` đã gửi upload-intents.
 *  - Không có chặn MIME/dung lượng ở CLIENT trước khi gọi mạng.
 *  - Lỗi mạng khi PUT (không phải status non-ok) hiện câu CHUNG thay vì câu upload — sửa bằng cách
 *    gộp CẢ HAI đường hỏng của PUT thành cùng một `UploadFailedError`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_SIZE_BYTES,
  putFileToR2,
  resolveUploadMime,
  submitAssignmentFlow,
  UPLOAD_FILE_ACCEPT,
  UploadFailedError,
  UploadRejectedError,
} from "./submit-flow.js";

/** Mặc định MỘT MIME có trong whitelist (`application/pdf`) — test PUT/submit KHÔNG nhắm vào chặn MIME. */
function fakeFile(name = "bai.pdf", type = "application/pdf"): File {
  return new File(["nội dung bài làm"], name, { type });
}

test("có file, PUT thành công → đúng THỨ TỰ intent → put → submit, uploadIds đúng upload_id vừa nhận", async () => {
  const calls: string[] = [];
  const ket = await submitAssignmentFlow(
    { file: fakeFile(), submissionText: null, externalUrl: null, cohortId: 12 },
    {
      createUploadIntent: async (meta) => {
        calls.push(`intent:${meta.file_name}:${meta.mime_type}:${meta.size_bytes}:${meta.cohort_id}`);
        return { upload_id: "u1", upload_url: "https://r2.test/put/u1" };
      },
      putFile: async (url, _file, mimeType) => {
        calls.push(`put:${url}:${mimeType}`);
        return { ok: true, status: 200 };
      },
      submitAssignment: async (body) => {
        calls.push(`submit:${JSON.stringify(body)}`);
        return { ok: true };
      },
    },
  );
  assert.deepEqual(calls, [
    // `size` là SỐ BYTE UTF-8 thật của `File` (jsdom tự tính) — "nội dung bài làm" có dấu, không
    // phải độ dài ký tự (17); ghi cứng đúng số jsdom trả, không đoán. D20 — `cohort_id` đi kèm.
    "intent:bai.pdf:application/pdf:20:12",
    // `putFile` nhận ĐÚNG `mimeType` vừa gửi `createUploadIntent` — MỘT nguồn duy nhất, không đọc
    // lại `file.type` ở chỗ khác (review remediation B-T3).
    "put:https://r2.test/put/u1:application/pdf",
    // D20 — `cohort_id` LUÔN đi kèm (KHÔNG optional, khác `submissionText`/`externalUrl`).
    'submit:{"uploadIds":["u1"],"cohort_id":12}',
  ]);
  assert.deepEqual(ket, { ok: true });
});

test("PUT R2 THẤT BẠI (status không ok) → KHÔNG gọi submitAssignment lần nào, ném UploadFailedError", async () => {
  let submitGoi = 0;
  await assert.rejects(
    () =>
      submitAssignmentFlow(
        { file: fakeFile(), submissionText: null, externalUrl: null, cohortId: 12 },
        {
          createUploadIntent: async () => ({ upload_id: "u1", upload_url: "https://r2.test/put/u1" }),
          putFile: async () => ({ ok: false, status: 500 }),
          submitAssignment: async () => {
            submitGoi += 1;
            return { ok: true };
          },
        },
      ),
    UploadFailedError,
  );
  // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT NHẤT của file này — xem docstring đầu file.
  assert.equal(submitGoi, 0);
});

test("PUT R2 NÉM LỖI (mất mạng, không phải status non-ok) → CŨNG là UploadFailedError, KHÔNG gọi submitAssignment", async () => {
  let submitGoi = 0;
  let bat: unknown = null;
  try {
    await submitAssignmentFlow(
      { file: fakeFile(), submissionText: null, externalUrl: null, cohortId: 12 },
      {
        createUploadIntent: async () => ({ upload_id: "u1", upload_url: "https://r2.test/put/u1" }),
        putFile: async () => {
          throw new Error("network down");
        },
        submitAssignment: async () => {
          submitGoi += 1;
          return {};
        },
      },
    );
    assert.fail("phải ném lỗi");
  } catch (err) {
    bat = err;
  }
  // Review remediation B-T3 (finding "network error on PUT shows the generic sentence"): bản đầu để
  // lỗi mạng trồi ra dạng `Error` trần — `AssignmentSection` không nhận diện được, rơi vào câu
  // CHUNG thay vì câu upload đúng ngữ cảnh. Ở đây bọc thành `UploadFailedError`, CÙNG LOẠI với case
  // non-2xx phía trên, để màn hình hiện MỘT câu nhất quán cho "PUT hỏng" bất kể hỏng kiểu gì.
  assert.ok(bat instanceof UploadFailedError, `phải là UploadFailedError, thực tế: ${String(bat)}`);
  assert.equal(submitGoi, 0);
});

test("KHÔNG có file → bỏ qua createUploadIntent/putFile hoàn toàn, gọi thẳng submit với uploadIds RỖNG", async () => {
  const calls: string[] = [];
  await submitAssignmentFlow(
    { file: null, submissionText: "bài làm bằng chữ", externalUrl: null, cohortId: 12 },
    {
      createUploadIntent: async () => {
        calls.push("intent");
        return { upload_id: "x", upload_url: "y" };
      },
      putFile: async () => {
        calls.push("put");
        return { ok: true, status: 200 };
      },
      submitAssignment: async (body) => {
        calls.push(`submit:${JSON.stringify(body)}`);
        return { ok: true };
      },
    },
  );
  // KHẲNG ĐỊNH PHỦ ĐỊNH — "intent"/"put" TUYỆT ĐỐI không xuất hiện khi không có file.
  assert.deepEqual(calls, [
    'submit:{"uploadIds":[],"submissionText":"bài làm bằng chữ","cohort_id":12}',
  ]);
});

test("submissionText null, externalUrl có giá trị → `submissionText` thành `undefined` (KHÔNG phải chuỗi 'null')", async () => {
  let goiBody: Record<string, unknown> | null = null;
  await submitAssignmentFlow(
    { file: null, submissionText: null, externalUrl: "https://example.test/bai", cohortId: 12 },
    {
      createUploadIntent: async () => ({ upload_id: "x", upload_url: "y" }),
      putFile: async () => ({ ok: true, status: 200 }),
      submitAssignment: async (body) => {
        goiBody = body;
        return {};
      },
    },
  );
  // `undefined` KHÔNG phải "thiếu key" dưới `assert.deepEqual` strict (Node phân biệt key có mặt
  // với giá trị `undefined` và key vắng mặt) — so trực tiếp property, không so nguyên object.
  assert.ok(goiBody !== null);
  assert.equal((goiBody as Record<string, unknown>).submissionText, undefined);
  assert.equal((goiBody as Record<string, unknown>).externalUrl, "https://example.test/bai");
  assert.deepEqual((goiBody as Record<string, unknown>).uploadIds, []);
  // D20 — `cohort_id` LUÔN đi kèm.
  assert.equal((goiBody as Record<string, unknown>).cohort_id, 12);
});

// ── Chặn MIME/dung lượng Ở CLIENT — TRƯỚC bất kỳ lời gọi mạng nào ──────────────────────────

test("MIME không nằm trong whitelist → UploadRejectedError('INVALID_MIME_TYPE'), KHÔNG gọi createUploadIntent/putFile", async () => {
  let intentGoi = 0;
  let putGoi = 0;
  await assert.rejects(
    () =>
      submitAssignmentFlow(
        { file: fakeFile("virus.exe", "application/x-msdownload"), submissionText: null, externalUrl: null, cohortId: 12 },
        {
          createUploadIntent: async () => {
            intentGoi += 1;
            return { upload_id: "u1", upload_url: "https://r2.test/put/u1" };
          },
          putFile: async () => {
            putGoi += 1;
            return { ok: true, status: 200 };
          },
          submitAssignment: async () => ({}),
        },
      ),
    (err: unknown) => err instanceof UploadRejectedError && err.code === "INVALID_MIME_TYPE",
  );
  // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT — "chặn Ở CLIENT" nghĩa là KHÔNG một request mạng nào chạy.
  assert.equal(intentGoi, 0);
  assert.equal(putGoi, 0);
});

test("`application/x-msdownload` KHÔNG nằm trong whitelist thật (fixture không tự bịa loại bị cấm)", () => {
  assert.equal(ALLOWED_UPLOAD_MIME_TYPES.has("application/x-msdownload"), false);
});

test("file vượt quá 25 MiB → UploadRejectedError('FILE_SIZE_EXCEEDS_LIMIT'), KHÔNG gọi createUploadIntent", async () => {
  const fileToLon = new File([new Uint8Array(MAX_UPLOAD_SIZE_BYTES + 1)], "to.pdf", { type: "application/pdf" });
  let intentGoi = 0;
  await assert.rejects(
    () =>
      submitAssignmentFlow(
        { file: fileToLon, submissionText: null, externalUrl: null, cohortId: 12 },
        {
          createUploadIntent: async () => {
            intentGoi += 1;
            return { upload_id: "u1", upload_url: "https://r2.test/put/u1" };
          },
          putFile: async () => ({ ok: true, status: 200 }),
          submitAssignment: async () => ({}),
        },
      ),
    (err: unknown) => err instanceof UploadRejectedError && err.code === "FILE_SIZE_EXCEEDS_LIMIT",
  );
  assert.equal(intentGoi, 0);
});

test("file ĐÚNG BẰNG trần (MAX_UPLOAD_SIZE_BYTES) → KHÔNG bị chặn (biên đóng, cùng luật server `>`)", async () => {
  const fileVuaKhop = new File([new Uint8Array(MAX_UPLOAD_SIZE_BYTES)], "vua.pdf", { type: "application/pdf" });
  const ket = await submitAssignmentFlow(
    { file: fileVuaKhop, submissionText: null, externalUrl: null, cohortId: 12 },
    {
      createUploadIntent: async () => ({ upload_id: "u1", upload_url: "https://r2.test/put/u1" }),
      putFile: async () => ({ ok: true, status: 200 }),
      submitAssignment: async () => ({ ok: true }),
    },
  );
  assert.deepEqual(ket, { ok: true });
});

// ── `putFileToR2` — bản triển khai thật, kiểm đúng `init` gửi cho `fetch` ──────────────────

test("putFileToR2: gửi credentials:'omit' và Content-Type ĐÚNG mimeType tham số (KHÔNG đọc lại file.type)", async () => {
  const original = globalThis.fetch;
  // Định nghĩa-chắc-chắn (`!`) — cùng khuôn `deferredFetch` (`test/kit.tsx`): gán trong closure của
  // `globalThis.fetch`, tránh cùng vướng mắc TS control-flow narrowing đã gặp ở
  // `AssignmentSection.spec.tsx` (biến `| null` reassign trong closure lồng bị TS suy hẹp về `never`).
  let ghiLai!: { method?: string; credentials?: RequestCredentials; contentType?: string | null; body?: unknown };
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    ghiLai = {
      method: init?.method,
      credentials: init?.credentials,
      contentType: headers.get("Content-Type"),
      body: init?.body,
    };
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  try {
    // File tự khai `type: "text/plain"` nhưng ta CỐ TÌNH truyền `mimeType` KHÁC — chứng minh
    // `putFileToR2` dùng ĐÚNG tham số, không lén đọc lại `file.type`.
    const file = new File(["x"], "bai.pdf", { type: "text/plain" });
    const ket = await putFileToR2("https://r2.test/put/u9", file, "application/pdf");
    assert.equal(ket.ok, true);
    assert.equal(ghiLai.method, "PUT");
    assert.equal(ghiLai.credentials, "omit");
    assert.equal(ghiLai.contentType, "application/pdf");
  } finally {
    globalThis.fetch = original;
  }
});

test("whitelist nhận thêm ảnh JPG, WebP, HEIC, HEIF và vẫn nhận các loại cũ", () => {
  for (const mime of ["image/jpeg", "image/webp", "image/heic", "image/heif", "image/png", "application/pdf", "application/zip", "application/json"]) {
    assert.equal(ALLOWED_UPLOAD_MIME_TYPES.has(mime), true, mime);
  }
  for (const mime of ["image/gif", "image/svg+xml", "video/mp4"]) assert.equal(ALLOWED_UPLOAD_MIME_TYPES.has(mime), false, mime);
});

test("accept của ô chọn file có mọi MIME trong whitelist cùng đuôi .heic và .heif", () => {
  const accept = UPLOAD_FILE_ACCEPT.split(",");
  for (const mime of ALLOWED_UPLOAD_MIME_TYPES) assert.ok(accept.includes(mime), mime);
  assert.ok(accept.includes(".heic") && accept.includes(".heif"));
});

test("resolveUploadMime: có File.type thì dùng đúng File.type; rỗng thì suy từ đuôi, không phân biệt hoa thường", () => {
  assert.equal(resolveUploadMime(new File(["x"], "a.heic", { type: "image/heic" })), "image/heic");
  assert.equal(resolveUploadMime(new File(["x"], "a.jpg", { type: "application/pdf" })), "application/pdf");
  const cases: Array<[string, string]> = [
    ["IMG_0001.HEIC", "image/heic"],
    ["anh.heif", "image/heif"],
    ["anh.jpg", "image/jpeg"],
    ["anh.JPEG", "image/jpeg"],
    ["anh.webp", "image/webp"],
    ["anh.png", "image/png"],
    ["anh.tai.lieu.heic", "image/heic"],
    ["khong-duoi", ""],
    ["bai.exe", ""],
    ["bai.heic.exe", ""],
  ];
  for (const [name, expected] of cases) assert.equal(resolveUploadMime(new File(["x"], name, { type: "" })), expected, name);
});

test("ảnh HEIC có File.type rỗng: xin vé và PUT cùng một MIME suy từ đuôi, rồi nộp bài", async () => {
  const goi: string[] = [];
  const heic = new File(["heic"], "IMG_1234.HEIC", { type: "" });
  await submitAssignmentFlow(
    { file: heic, submissionText: null, externalUrl: null, cohortId: 12 },
    {
      createUploadIntent: async (meta) => {
        goi.push(`intent:${meta.mime_type}`);
        return { upload_id: "u-1", upload_url: "https://r2.example.test/put" };
      },
      putFile: async (_url, _file, mimeType) => {
        goi.push(`put:${mimeType}`);
        return { ok: true, status: 200 };
      },
      submitAssignment: async (body) => {
        goi.push(`submit:${body.uploadIds.join(",")}`);
        return "ok";
      },
    },
  );
  assert.deepEqual(goi, ["intent:image/heic", "put:image/heic", "submit:u-1"]);
});

test("ảnh JPG và WebP có File.type đầy đủ đi qua, không bị chặn ở client", async () => {
  for (const [name, type] of [["a.jpg", "image/jpeg"], ["a.webp", "image/webp"], ["a.heif", "image/heif"]] as const) {
    let mimeXin = "";
    await submitAssignmentFlow(
      { file: new File(["x"], name, { type }), submissionText: null, externalUrl: null, cohortId: 12 },
      {
        createUploadIntent: async (meta) => {
          mimeXin = meta.mime_type;
          return { upload_id: "u", upload_url: "https://r2.example.test/put" };
        },
        putFile: async () => ({ ok: true, status: 200 }),
        submitAssignment: async () => "ok",
      },
    );
    assert.equal(mimeXin, type);
  }
});

test("đuôi lạ và File.type rỗng ⇒ UploadRejectedError('INVALID_MIME_TYPE') ngay ở client, không xin vé", async () => {
  let intentGoi = 0;
  await assert.rejects(
    () =>
      submitAssignmentFlow(
        { file: new File(["x"], "bai.exe", { type: "" }), submissionText: null, externalUrl: null, cohortId: 12 },
        {
          createUploadIntent: async () => {
            intentGoi += 1;
            return { upload_id: "u", upload_url: "https://r2.example.test/put" };
          },
          putFile: async () => ({ ok: true, status: 200 }),
          submitAssignment: async () => "ok",
        },
      ),
    (err: unknown) => err instanceof UploadRejectedError && err.code === "INVALID_MIME_TYPE",
  );
  assert.equal(intentGoi, 0);
});
