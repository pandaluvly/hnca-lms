import {
  extractYoutubeVideoId,
  normalizeSessionLocationInput,
  checkinWindowIndex,
  checkinWindowEnd,
  computeCheckinCode,
  CHECKIN_WINDOW_SECONDS,
  CHECKIN_CODE_LENGTH,
} from "./cohorts.types";

/**
 * `extractYoutubeVideoId` — DR-web-hoc-vien-v1 D3/A-1, D4, PLAN-web-hoc-vien-A-api Việc 5.
 * Test bảng cho hàm THUẦN tách video id YouTube 11 ký tự từ link staff dán, đúng Acceptance
 * row T5 "ba dạng link YouTube cùng ra một id" + "link Drive/`http://`/id sai độ dài ⇒ 400"
 * (mã 400 là việc của `CohortsService.setSessionRecording`, hàm này chỉ trả `null`/id).
 */
const VIDEO_ID = "dQw4w9WgXcQ"; // 11 ký tự, đúng charset YouTube thật (video "Never Gonna Give You Up").

describe("extractYoutubeVideoId", () => {
  const accepted: Array<[string, string]> = [
    ["youtu.be/<id> không scheme", `youtu.be/${VIDEO_ID}`],
    ["youtu.be/<id> có scheme https", `https://youtu.be/${VIDEO_ID}`],
    ["youtu.be/<id> scheme http (vẫn nhận — chỉ chặn scheme KHÁC http/https)", `http://youtu.be/${VIDEO_ID}`],
    ["youtube.com/watch?v=<id>", `https://www.youtube.com/watch?v=${VIDEO_ID}`],
    ["watch?v=<id> không www, thêm query khác", `https://youtube.com/watch?v=${VIDEO_ID}&t=30s`],
    ["watch?v=<id> query si/feature (YouTube share link thật)", `https://youtube.com/watch?v=${VIDEO_ID}&si=abc&feature=share`],
    ["youtube.com/live/<id>", `https://www.youtube.com/live/${VIDEO_ID}`],
    ["live/<id> thêm query", `https://youtube.com/live/${VIDEO_ID}?feature=share`],
    ["subdomain m. (mobile)", `https://m.youtube.com/watch?v=${VIDEO_ID}`],
    ["youtu.be/<id> có / cuối", `https://youtu.be/${VIDEO_ID}/`],
    ["live/<id> có / cuối", `https://youtube.com/live/${VIDEO_ID}/`],
    // Remediation A-T5-split — `URL` hạ chữ hostname tự động, bảng phải GHIM lại hành vi đó
    // (không phải suy đoán): host viết hoa vẫn phải được NHẬN.
    ["host viết HOA (www.YOUTUBE.com)", `https://WWW.YOUTUBE.COM/watch?v=${VIDEO_ID}`],
    ["host viết HOA, không scheme (YOUTU.BE)", `YOUTU.BE/${VIDEO_ID}`],
  ];

  it.each(accepted)("%s -> đúng video id 11 ký tự", (_label, url) => {
    expect(extractYoutubeVideoId(url)).toBe(VIDEO_ID);
  });

  it("Acceptance T5: ba dạng link CÙNG ra MỘT id", () => {
    const ids = [
      `https://youtu.be/${VIDEO_ID}`,
      `https://www.youtube.com/watch?v=${VIDEO_ID}`,
      `https://www.youtube.com/live/${VIDEO_ID}`,
    ].map((url) => extractYoutubeVideoId(url));
    expect(ids).toEqual([VIDEO_ID, VIDEO_ID, VIDEO_ID]);
  });

  const rejected: Array<[string, string]> = [
    ["Google Drive link", `https://drive.google.com/file/d/${VIDEO_ID}1234567/view`],
    ["domain khác hoàn toàn, có http://", "http://example.com/video"],
    ["youtube.com nhưng path không phải watch/live", `https://youtube.com/channel/${VIDEO_ID}`],
    ["id ngắn hơn 11 ký tự (10)", `https://youtu.be/${VIDEO_ID.slice(0, 10)}`],
    ["id dài hơn 11 ký tự (12)", `https://youtu.be/${VIDEO_ID}X`],
    ["watch?v= id sai độ dài", `https://youtube.com/watch?v=${VIDEO_ID.slice(0, 5)}`],
    ["watch thiếu tham số v", "https://youtube.com/watch?t=30s"],
    ["ký tự ngoài charset [A-Za-z0-9_-]", `https://youtu.be/dQw4w9WgX!Q`],
    ["chuỗi rỗng", ""],
    ["URL không parse được (khoảng trắng)", "khong phai url"],
    // Remediation A-T5-rem (review độc lập, finding "Important") — 3 nhóm counterexample cụ thể
    // reviewer nêu: scheme khác http/https, path thừa sau id hợp lệ, userinfo/port.
    ["scheme ftp:// (không phải http/https)", `ftp://youtube.com/watch?v=${VIDEO_ID}`],
    ["scheme file:// (không phải http/https)", `file://youtu.be/${VIDEO_ID}`],
    ["youtu.be/<id>/extra — path thừa sau id hợp lệ", `https://youtu.be/${VIDEO_ID}/extra`],
    ["youtube.com/watch/extra?v=<id> — path thừa", `https://youtube.com/watch/extra?v=${VIDEO_ID}`],
    ["youtube.com/live/<id>/extra — path thừa", `https://youtube.com/live/${VIDEO_ID}/extra`],
    ["userinfo user@host", `https://user@youtu.be/${VIDEO_ID}`],
    ["port khác mặc định", `https://youtu.be:8080/${VIDEO_ID}`],
    ["music.youtube.com — mặc định TỪ CHỐI, không nằm trong 4 host Panda chốt", `https://music.youtube.com/watch?v=${VIDEO_ID}`],
    ["youtube-nocookie.com — mặc định TỪ CHỐI", `https://www.youtube-nocookie.com/embed/${VIDEO_ID}`],
    ["subdomain giả kiểu m.youtube.com.evil.com", `https://m.youtube.com.evil.com/watch?v=${VIDEO_ID}`],
    ["subdomain giả kiểu evilyoutu.be", `https://evilyoutu.be/${VIDEO_ID}`],
    // Remediation A-T5-split (review scoped, "narrow parser gap") — reviewer nêu đích danh 4 nhóm:
    // `v` lặp, `v` sai định dạng qua `watch?v=`, host viết hoa (pin ở `accepted`), host có `.` cuối.
    ["watch?v=<A>&v=<B> — TRÙNG param v, URL mơ hồ về video nào", `https://youtube.com/watch?v=${VIDEO_ID}&v=aaaaaaaaaaa`],
    ["watch?v=<A>&v=<A> — trùng param v CÙNG giá trị vẫn mơ hồ (URL sai định dạng, không phải id sai)", `https://youtube.com/watch?v=${VIDEO_ID}&v=${VIDEO_ID}`],
    ["watch?v= dài 12 ký tự", `https://youtube.com/watch?v=${VIDEO_ID}X`],
    ["watch?v= có ký tự ngoài charset", `https://youtube.com/watch?v=${VIDEO_ID.slice(0, 10)}!`],
    ["watch?v= chứa ký tự encode giải mã ra ngoài charset (%20 -> space)", `https://youtube.com/watch?v=${VIDEO_ID.slice(0, 10)}%20`],
    ["host có dấu . cuối (youtube.com.) — không nằm trong allowlist đóng", `https://youtube.com./watch?v=${VIDEO_ID}`],
    ["host có dấu . cuối (youtu.be.) — không nằm trong allowlist đóng", `https://youtu.be./${VIDEO_ID}`],
  ];

  it.each(rejected)("%s -> null (Service map 400 UNSUPPORTED_RECORDING_URL)", (_label, url) => {
    expect(extractYoutubeVideoId(url)).toBeNull();
  });
});

/**
 * `normalizeSessionLocationInput` — DR-web-hoc-vien-v1 §7 D16, remediation (Control ruling, review
 * độc lập CHANGES_REQUESTED trên `56b070e`). Hàm THUẦN kiểm body `PUT /v1/cohort-sessions/:id/location`
 * khớp ĐÚNG một trong hai hình "set"/"clear" — Service map `null` sang `400 VALIDATION_FAILED`.
 */
describe("normalizeSessionLocationInput", () => {
  it("clear: cả ba null -> { kind: 'clear' }", () => {
    expect(normalizeSessionLocationInput({ name: null, address: null, mapUrl: null })).toEqual({
      kind: "clear",
    });
  });

  it("set: name/address non-empty, mapUrl null -> { kind: 'set', mapUrl: null }", () => {
    expect(
      normalizeSessionLocationInput({ name: "Văn phòng", address: "123 ABC", mapUrl: null }),
    ).toEqual({ kind: "set", name: "Văn phòng", address: "123 ABC", mapUrl: null });
  });

  it("set: name/address non-empty, mapUrl một chuỗi -> giữ NGUYÊN mapUrl (Service tự kiểm https://)", () => {
    expect(
      normalizeSessionLocationInput({
        name: "Văn phòng",
        address: "123 ABC",
        mapUrl: "http://maps.google.com/?q=x", // CỐ Ý sai scheme — hàm này KHÔNG kiểm định dạng URL
      }),
    ).toEqual({ kind: "set", name: "Văn phòng", address: "123 ABC", mapUrl: "http://maps.google.com/?q=x" });
  });

  it("trim: khoảng trắng bọc quanh name/address/mapUrl bị cắt trước khi trả về", () => {
    expect(
      normalizeSessionLocationInput({
        name: "  Văn phòng  ",
        address: "  123 ABC  ",
        mapUrl: "  https://maps.google.com/?q=x  ",
      }),
    ).toEqual({
      kind: "set",
      name: "Văn phòng",
      address: "123 ABC",
      mapUrl: "https://maps.google.com/?q=x",
    });
  });

  const invalidMixes: Array<[string, { name: string | null; address: string | null; mapUrl: string | null }]> = [
    ["name null, address có giá trị", { name: null, address: "Địa chỉ", mapUrl: null }],
    ["name có giá trị, address null", { name: "Tên", address: null, mapUrl: null }],
    ["name null, address null, mapUrl có giá trị (không phải 'clear' thật)", { name: null, address: null, mapUrl: "https://x" }],
    ["name rỗng sau trim", { name: "   ", address: "Địa chỉ", mapUrl: null }],
    ["address rỗng sau trim", { name: "Tên", address: "   ", mapUrl: null }],
    ["cả name lẫn address rỗng sau trim (khác 'clear' — không phải null)", { name: "", address: "", mapUrl: null }],
    ["name rỗng, address null", { name: "", address: null, mapUrl: null }],
  ];

  it.each(invalidMixes)("tổ hợp nửa vời (%s) -> null (Service map 400 VALIDATION_FAILED)", (_label, input) => {
    expect(normalizeSessionLocationInput(input)).toBeNull();
  });
});

/**
 * `checkinWindowIndex`/`checkinWindowEnd`/`computeCheckinCode` — DR-web-hoc-vien-v1 §7 D17,
 * PLAN-web-hoc-vien-F-offline Task 3. Integration test (`cohort-session-checkin.integration.spec.ts`)
 * kiểm toàn bộ luồng qua Service; đây chỉ test BA hàm THUẦN đứng sau nó.
 */
describe("checkinWindowIndex / checkinWindowEnd — D17 cửa sổ 30 giây", () => {
  it("cùng chỉ số cửa sổ trong SUỐT 30 giây, đổi chỉ số ngay khi qua biên (cả hai chiều)", () => {
    // Neo về đúng biên cửa sổ (bội số của 30s) để test không phụ thuộc số dư ngẫu nhiên của một
    // mốc thời gian bất kỳ — biên là chỗ duy nhất chỉ số THỰC SỰ đổi.
    const epochSeconds = Math.floor(new Date("2026-09-11T10:00:00.000Z").getTime() / 1000);
    const alignedBoundary = new Date(
      (epochSeconds - (epochSeconds % CHECKIN_WINDOW_SECONDS)) * 1000,
    );
    const windowIndex = checkinWindowIndex(alignedBoundary);

    // Suốt cửa sổ [boundary, boundary + 30s) — CÙNG chỉ số.
    expect(checkinWindowIndex(new Date(alignedBoundary.getTime()))).toBe(windowIndex);
    expect(
      checkinWindowIndex(new Date(alignedBoundary.getTime() + CHECKIN_WINDOW_SECONDS * 1000 - 1)),
    ).toBe(windowIndex);

    // Qua biên — đổi chỉ số ĐÚNG MỘT đơn vị mỗi chiều.
    expect(checkinWindowIndex(new Date(alignedBoundary.getTime() - 1))).toBe(windowIndex - 1);
    expect(
      checkinWindowIndex(new Date(alignedBoundary.getTime() + CHECKIN_WINDOW_SECONDS * 1000)),
    ).toBe(windowIndex + 1);
  });

  it("checkinWindowEnd trả đúng mốc kết thúc — (windowIndex + 1) * 30 giây kể từ epoch", () => {
    const windowIndex = 1_000_000;
    expect(checkinWindowEnd(windowIndex).getTime()).toBe(
      (windowIndex + 1) * CHECKIN_WINDOW_SECONDS * 1000,
    );
  });
});

describe("computeCheckinCode — D17 'token = truncated HMAC-SHA256(checkin_secret, session_id ‖ window)'", () => {
  const secret = "f-t3-test-secret-0123456789abcdef";

  it("thuần/deterministic: cùng (secret, sessionId, window) luôn ra CÙNG mã, đúng độ dài đã khai", () => {
    const a = computeCheckinCode(secret, 42n, 1000);
    const b = computeCheckinCode(secret, 42n, 1000);
    expect(a).toBe(b);
    expect(a).toHaveLength(CHECKIN_CODE_LENGTH);
  });

  it("MUTATION CHECK: đổi RIÊNG TỪNG tham số (secret / sessionId / window) đều phải đổi mã — một hàm 'quên' ký theo window (mã không xoay theo thời gian) hoặc quên ký theo sessionId (một secret dùng chéo được cho buổi khác) sẽ làm assertion tương ứng dưới đây ĐỎ", () => {
    const base = computeCheckinCode(secret, 42n, 1000);
    expect(computeCheckinCode("mot-secret-khac-hoan-toan", 42n, 1000)).not.toBe(base);
    expect(computeCheckinCode(secret, 43n, 1000)).not.toBe(base);
    expect(computeCheckinCode(secret, 42n, 1001)).not.toBe(base);
    expect(computeCheckinCode(secret, 42n, 999)).not.toBe(base);
  });
});
