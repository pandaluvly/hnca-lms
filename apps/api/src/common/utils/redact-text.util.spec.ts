import { redactSecretsInText } from "@hnca/shared";

/**
 * Ca lo ngại được nêu đích danh trong review 2026-08-31: exception ném từ
 * tầng driver mang cả connection string, rồi bị `beforeSend` của GlitchTip
 * gửi ra ngoài process. Bộ test này canh đúng ca đó và các họ hàng của nó.
 */
describe("redactSecretsInText", () => {
  it("che phần user:pass@ của connection string Postgres (ca đã nêu đích danh trong review)", () => {
    const out = redactSecretsInText(
      "connect ECONNREFUSED postgresql://hnca:sieu-bi-mat@100.64.0.10:5433/hnca_prod", // secret-scan: ignore (mẫu giả)
    );

    expect(out).not.toContain("sieu-bi-mat");
    expect(out).toContain("[REDACTED]");
    // Phần KHÔNG nhạy cảm phải còn lại, nếu không thì stack trace mất hết giá trị debug.
    expect(out).toContain("ECONNREFUSED");
  });

  it("che connection string Redis (Phase 3 sẽ nối Redis thật)", () => {
    const out = redactSecretsInText("redis://default:mat-khau-redis@10.0.0.5:6379");
    expect(out).not.toContain("mat-khau-redis");
  });

  it("che Bearer token", () => {
    const out = redactSecretsInText("upstream trả 401, header: Authorization: Bearer abc123xyzsecret");
    expect(out).not.toContain("abc123xyzsecret");
  });

  it("che Anthropic và OpenAI provider API key, giữ nguyên chữ quanh key", () => {
    const anthropic = `sk-ant-api03-${"a".repeat(32)}`;
    const anthropicAdmin = `sk-ant-admin01-${"c".repeat(32)}`;
    const openAi = `sk-proj-${"b".repeat(32)}`;
    const legacyOpenAi = `sk-${"d".repeat(32)}`;
    const out = redactSecretsInText(`trước ${anthropic} giữa ${anthropicAdmin} rồi ${openAi} và ${legacyOpenAi} sau`);

    expect(out).toBe("trước [REDACTED] giữa [REDACTED] rồi [REDACTED] và [REDACTED] sau");
  });

  it("không redact từ bình thường chỉ gần hình dạng provider API key", () => {
    const normalTokens = "sk-ip, task-ant, sk-ant-design, sk-ant-test, sk-something-very-long-kebab-case-word";
    expect(redactSecretsInText(normalTokens)).toBe(normalTokens);
  });

  it("che chuỗi hình dạng JWT", () => {
    const jwt = `${"a".repeat(24)}.${"b".repeat(24)}.${"c".repeat(24)}`;
    expect(redactSecretsInText(`token=${jwt}`)).not.toContain(jwt);
  });

  it("che chuỗi số dài kiểu account/card", () => {
    expect(redactSecretsInText("chuyển khoản tới 0123456789012")).not.toContain("0123456789012");
  });

  it("chuỗi không chứa gì nhạy cảm -> giữ NGUYÊN VĂN (không redact quá tay)", () => {
    const msg = "Cannot read properties of undefined (reading 'cohortId') at EscalationsService.assignTicket";
    expect(redactSecretsInText(msg)).toBe(msg);
  });

  it("KHÔNG cắt ngắn — khác redactErrorMessage của worker (§11.2 truncate 500 là quy tắc riêng của dead-letter)", () => {
    const long = "x".repeat(2_000);
    expect(redactSecretsInText(long)).toHaveLength(2_000);
  });
});

describe("redactSecretsInText — chống catastrophic backtracking (finding sol vòng 6)", () => {
  it("chuỗi dài KHÔNG có @ phải xử lý gần như tức thì, không O(n²)", () => {
    // Bản regex email đầu tiên: 829ms cho 20k, 13.2 GIÂY cho 80k -> chặn
    // event loop của worker. Lớp giám sát tự làm treo app nó đang canh.
    // NGƯỠNG 3000ms, KHÔNG phải 300ms — và đây là bài học, không phải nới
    // tay cho dễ qua: bản 300ms XANH khi chạy riêng file (197ms) nhưng ĐỎ
    // khi chạy cả suite, vì jest chạy song song nhiều worker và test đo
    // ĐỒNG HỒ TƯỜNG thì phụ thuộc tải máy. Một test đo thời gian mà đặt
    // ngưỡng sát giá trị đo được là test FLAKY — nó sẽ đỏ ngẫu nhiên trên
    // CI và dạy người ta thói quen "chạy lại là xanh", tức phá luôn giá trị
    // của mọi test khác.
    // 3000ms vẫn phân biệt được: bản hỏng mất ~13.500ms, tức hơn 4 lần
    // ngưỡng. Đã kiểm bằng mutation, không phải đoán.
    const t = Date.now();
    redactSecretsInText("a".repeat(80_000));
    expect(Date.now() - t).toBeLessThan(3000);
  });

  it("vẫn bắt đúng email sau khi chặn độ dài", () => {
    expect(redactSecretsInText("user hocvien@example.com")).not.toContain("hocvien@example.com");
    expect(redactSecretsInText("a@b.co.uk")).not.toContain("a@b.co.uk");
  });
});

describe("redactSecretsInText — JWT quét tuyến tính, không chặn độ dài (finding sol vòng 7)", () => {
  const seg = (n: number, c: string) => c.repeat(n);

  it("JWT có đoạn > 512 ký tự VẪN bị redact — bản chặn {20,512} bỏ lọt hoàn toàn", () => {
    // Ca nguyên văn sol đưa ra: 24/513/86. Token nhiều claim của IdP thường
    // vượt 512. Bản chặn độ dài KHÔNG KHỚP GÌ CẢ ⇒ rò còn tệ hơn bản gốc.
    const jwt = `${seg(24, "a")}.${seg(513, "b")}.${seg(86, "c")}`;
    expect(redactSecretsInText(`token=${jwt}`)).toBe("token=[REDACTED]");
  });

  it("JWT rất lớn (5000 ký tự một đoạn) cũng redact", () => {
    const jwt = `${seg(40, "a")}.${seg(5000, "b")}.${seg(60, "c")}`;
    expect(redactSecretsInText(jwt)).toBe("[REDACTED]");
  });

  it("chuỗi ba đoạn NGẮN không phải JWT -> giữ nguyên (không redact quá tay)", () => {
    expect(redactSecretsInText("ab.cd.ef")).toBe("ab.cd.ef");
    expect(redactSecretsInText("file.spec.ts")).toBe("file.spec.ts");
  });

  it("giữ nguyên phần văn bản quanh JWT", () => {
    const jwt = `${seg(24, "a")}.${seg(24, "b")}.${seg(24, "c")}`;
    expect(redactSecretsInText(`truoc ${jwt} sau`)).toBe("truoc [REDACTED] sau");
  });

  it("hai JWT trong cùng chuỗi -> redact cả hai", () => {
    const j = (c: string) => `${seg(24, c)}.${seg(24, c)}.${seg(24, c)}`;
    expect(redactSecretsInText(`${j("a")} va ${j("b")}`)).toBe("[REDACTED] va [REDACTED]");
  });
});

describe("redactJwtLike — chuỗi nhiều hơn 3 đoạn (finding Opus)", () => {
  const seg = (n: number, c: string) => c.repeat(n);
  it("chuỗi 4 đoạn -> nuốt HẾT, không chừa lại chữ ký", () => {
    // Bản đầu dừng ở đúng 3 đoạn: `A.B.C.D` -> "[REDACTED].D", tức rò một
    // phần token. "Rò một phần" vẫn là rò.
    const v = `${seg(24, "a")}.${seg(24, "b")}.${seg(24, "c")}.${seg(24, "d")}`;
    expect(redactSecretsInText(`t=${v}`)).toBe("t=[REDACTED]");
  });
  it("chuỗi 5 đoạn cũng nuốt hết", () => {
    const v = `${seg(24, "a")}.${seg(24, "b")}.${seg(24, "c")}.${seg(24, "d")}.${seg(24, "e")}`;
    expect(redactSecretsInText(v)).toBe("[REDACTED]");
  });
});

describe("redactSensitiveQueryParams — quét tay tuyến tính (finding sol, vòng cuối)", () => {
  it("redact GIÁ TRỊ, giữ TÊN tham số", () => {
    expect(redactSecretsInText("GET /reset?token=abc123 that bai")).toBe("GET /reset?token=[REDACTED] that bai");
  });

  it("nhiều param, chỉ đụng cái nhạy cảm", () => {
    expect(redactSecretsInText("/x?a=1&apiKey=SECRET9&b=2")).toBe("/x?a=1&apiKey=[REDACTED]&b=2");
  });

  it("param không nhạy cảm -> giữ nguyên (không dọn quá tay)", () => {
    expect(redactSecretsInText("/x?page=2&sort=asc")).toBe("/x?page=2&sort=asc");
  });

  it("ADVERSARIAL: tên param dài lặp keyword mà KHÔNG có `=` -> phải nhanh", () => {
    // Bản regex `[?&][\w-]*(keyword)[\w-]*=` có `*` chồng lấn hai bên
    // keyword ⇒ backtracking bậc hai. Đo thật: 4.921ms cho 80k. Đây là lần
    // THỨ BA trong nhánh này regex quay lui bậc hai (trước đó: JWT, email).
    const t = Date.now();
    redactSecretsInText(`?${"key".repeat(26_666)}`);
    expect(Date.now() - t).toBeLessThan(3000);
  });

  it("ADVERSARIAL: rất nhiều dấu `?` rồi tới chuỗi dài -> trần tên param phải chặn được", () => {
    // Không chặn độ dài TÊN param thì `????...?aaaa` lại thành bậc hai: mỗi
    // `?` quét hết phần đuôi.
    const t = Date.now();
    redactSecretsInText("?".repeat(40_000) + "a".repeat(40_000));
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

/**
 * CỔNG CHỐNG REDoS — không gắn với regex cụ thể nào.
 *
 * Trong cùng một nhánh, BA regex khác nhau trong module này đã quay lui bậc
 * hai (email 13,2s · JWT 14,7s · query param 4,9s). Sửa từng cái là đuổi
 * theo: người viết pattern THỨ TƯ sẽ lại mắc, và không ai canh.
 *
 * Bộ test này chấm CẢ HÀM với các hình dạng đầu vào đã từng phá redactor,
 * nên một pattern thêm sau này cũng bị soi mà không phải viết test riêng.
 * ⚠️ KHÔNG còn trần ĐẦU VÀO: nó từng tồn tại (`MAX_SCAN_LENGTH`) nhưng gây
 * RÒ Ở BIÊN (cắt làm mất dấu phân cách -> phần còn lại vô hình với scrubber),
 * nên đã đổi thành cắt ĐẦU RA. Hệ quả: chi phí quét KHÔNG còn được đóng trần
 * bằng cấu trúc nữa — bộ corpus này là lớp canh DUY NHẤT cho pattern thêm sau.
 */
describe("redactSecretsInText — cổng chống ReDoS (không gắn regex cụ thể)", () => {
  const N = 80_000;
  const shapes: Array<[string, string]> = [
    ["chữ cái dài, không dấu phân cách", "a".repeat(N)],
    ["chữ số dài", "1".repeat(N)],
    ["base64url dài, KHÔNG có dấu chấm", "aA0_-".repeat(N / 5)],
    ["lặp `key` sau `?`, KHÔNG có `=`", `?${"key".repeat(N / 3)}`],
    ["rất nhiều `?` rồi chuỗi dài", "?".repeat(N / 2) + "a".repeat(N / 2)],
    ["`Bearer` rồi chuỗi dài", `Bearer ${"a".repeat(N)}`],
    ["connection string thiếu `@`", `postgresql://${"a".repeat(N)}`],
    ["chuỗi dài KHÔNG có `@` (bẫy email)", "a.b-c_d".repeat(N / 7)],
    ["nhiều `@` nhưng không có domain hợp lệ", "a@".repeat(N / 2)],
    ["chấm rải đều (bẫy JWT)", "aaaaa.".repeat(N / 6)],
  ];

  it.each(shapes)("%s -> không được chậm bậc hai", (_name, input) => {
    const t = Date.now();
    redactSecretsInText(input);
    // 3000ms: bản hỏng mất 4.900-14.700ms nên vẫn phân biệt rõ, mà không
    // nhạy với tải máy khi jest chạy song song (bài học test flaky trước đó).
    expect(Date.now() - t).toBeLessThan(3000);
  });

  it("trần ĐẦU RA: chuỗi rất dài bị cắt, và NÓI RÕ là đã cắt", () => {
    const out = redactSecretsInText("x".repeat(20_000));
    expect(out.length).toBeLessThan(17_100);
    expect(out).toContain("CẮT BỚT");
  });

  it("cắt bớt KHÔNG làm mất redact ở phần được giữ", () => {
    expect(redactSecretsInText(`Bearer SECRET111 ${"x".repeat(20_000)}`)).toContain("[REDACTED]");
  });
});


/**
 * RÒ Ở BIÊN CẮT — finding review, và nó bác bỏ lý lẽ tôi từng viết.
 *
 * Bản đầu cắt input TRƯỚC khi quét, với lý lẽ "cắt bớt là an toàn vì bỏ đi
 * thì càng không gửi ra ngoài". SAI: cắt có thể xoá mất DẤU PHÂN CÁCH cần để
 * nhận diện, làm phần CÒN LẠI trở nên vô hình với scrubber.
 */
describe("redactSecretsInText — không được rò ở biên cắt", () => {
  const CAP = 16_384;
  const rep = (n: number, c: string) => c.repeat(n);

  it("JWT vắt qua mốc cắt (cắt rơi giữa payload) -> payload KHÔNG được đi nguyên văn", () => {
    const out = redactSecretsInText(rep(CAP - 1301, "x") + rep(900, "a") + "." + rep(900, "b") + "." + rep(900, "c"));
    expect(out).not.toContain(rep(400, "b"));
  });

  it("connection string vắt qua mốc (cắt mất chữ `@`) -> mật khẩu KHÔNG được đi nguyên văn", () => {
    const out = redactSecretsInText(rep(CAP - 29, "y") + "postgresql://user:MATKHAUTHAT@host/db");
    expect(out).not.toContain("MATKHAUTHAT");
  });
});

describe("redactSensitivePathSegments — token trong ĐOẠN PATH", () => {
  it("`/reset/abc123` -> redact đoạn sau, giữ tên đoạn", () => {
    expect(redactSecretsInText("GET /reset/abc123 failed")).toBe("GET /reset/[REDACTED] failed");
  });

  it("`/api/push/<token>` TƯƠNG ĐỐI — ca Kuma khi URL không có scheme", () => {
    // Lớp path-segment chỉ cần thiết cho URL TƯƠNG ĐỐI. URL tuyệt đối đã bị
    // `sanitizeUrlsInText` hạ xuống origin từ bước trước — mạnh hơn.
    expect(redactSecretsInText("POST /api/push/TOK9 loi")).toBe("POST /api/push/[REDACTED] loi");
  });

  it("`/api/push/<token>` TUYỆT ĐỐI -> hạ xuống origin, token biến mất", () => {
    const out = redactSecretsInText("POST https://s.test/api/push/TOK9 loi");
    expect(out).not.toContain("TOK9");
    expect(out).toContain("https://s.test");
  });

  // ⚠️ Bản đầu của test này chọn `apps/worker/src/shared/observability.ts` —
  // đường dẫn TÌNH CỜ không chứa đoạn nhạy cảm nào, nên nó XANH trong khi
  // `/auth/<file>` đang bị phá. "Test trông như có phủ mà không phủ" — đúng
  // lỗi repo đã ghi nợ ở vòng trước. Giờ dùng ĐƯỜNG DẪN THẬT của repo.
  it.each([
    ["module auth có thật trong repo", "at apps/api/src/modules/auth/auth.service.ts:88"],
    ["thư mục con của auth", "at apps/api/src/modules/auth/dto/login.dto.ts:12"],
    ["đường dẫn thường", "at apps/worker/src/shared/observability.ts:42"],
  ])("KHÔNG phá đường dẫn file trong stack trace — %s", (_n, p) => {
    expect(redactSecretsInText(p)).toBe(p);
  });

  it("query param có fragment `#` -> không nuốt sang fragment", () => {
    expect(redactSecretsInText("/x?token=a#frag")).toBe("/x?token=[REDACTED]#frag");
  });

  it("JWT `alg:none` (2 đoạn, chữ ký rỗng) cũng phải redact", () => {
    expect(redactSecretsInText(`t=${"a".repeat(30)}.${"b".repeat(30)}.`)).toBe("t=[REDACTED]");
  });

  it("URL tuyệt đối bị hạ xuống origin NGAY TRONG redactSecretsInText (phủ cả đường §11.2)", () => {
    // `redactErrorMessage` -> dead_letter_metadata GHI THẲNG VÀO DB, trước đây
    // không có lớp dọn URL nên token Telegram trong path đi nguyên văn.
    expect(redactSecretsInText("POST https://api.telegram.org/bot123:ABCSECRET/sendMessage loi"))
      .not.toContain("ABCSECRET");
  });

  it("khớp ĐÚNG CẢ ĐOẠN, không phải chuỗi con (`/keyboard/x` không dính)", () => {
    expect(redactSecretsInText("/keyboard/layout")).toBe("/keyboard/layout");
  });
});

describe("redactJwtLike — nhiều token trong CÙNG một chuỗi (finding vòng cuối)", () => {
  const r = (n: number, c: string) => c.repeat(n);
  const A = r(24, "a"), B = r(24, "b"), C = r(24, "c"), D = r(30, "d"), E = r(30, "e");

  // Bản trước chạy HAI vòng nối tiếp trên cùng `cursor`; vòng 3-đoạn bỏ qua
  // mọi thứ nằm TRƯỚC chỗ vòng 2-đoạn đã tiêu thụ. Mọi test JWT cũ chỉ đặt
  // MỘT secret mỗi chuỗi nên không ca nào lộ ra.
  it.each([
    ["JWT 3 đoạn rồi token 2 đoạn phía sau", `${A}.${B}.${C} va ${D}.${E}.`],
    ["JWT ở cuối câu (dấu chấm kết câu)", `${A}.${B}.${C}.`],
    ["4 đoạn + dấu chấm đóng", `${A}.${B}.${C}.${D}.`],
    ["hai JWT 3 đoạn", `${A}.${B}.${C} va ${r(24, "x")}.${r(24, "y")}.${r(24, "z")}`],
  ])("%s -> KHÔNG đoạn nào đi nguyên văn", (_n, input) => {
    const out = redactSecretsInText(input);
    for (const seg of [A, B, C, D, E, r(24, "x"), r(24, "y"), r(24, "z")]) expect(out).not.toContain(seg);
  });
});

describe("isSensitiveParamName — khớp TỪ TRỌN (finding vòng cuối)", () => {
  it.each(["?author=nam", "?monkey=1", "?design=modern", "?page=2"])(
    "%s -> KHÔNG redact (mảnh trần `auth`/`key`/`sig` từng nuốt nhầm)",
    (q) => expect(redactSecretsInText(q)).toBe(q),
  );

  it.each(["?token=X", "?apiKey=X", "?access_token=X", "?sessionId=X", "?signature=X"])(
    "%s -> PHẢI redact (không sửa hỏng chiều ngược lại)",
    (q) => expect(redactSecretsInText(q)).toContain("[REDACTED]"),
  );
});

describe("finding vòng Opus #16 — ba ca tôi sửa mà quên viết test", () => {
  const r = (n: number, c: string) => c.repeat(n);

  // 1) email regex nuốt version spec của package (over-redact lần 3)
  it.each(["@sentry/node@8.1.2", "pino@9.5.0", "Cannot find module @nestjs/core@10.4.1"])(
    "%s -> GIỮ NGUYÊN (nhãn cuối phải là CHỮ mới coi là email)",
    (v) => expect(redactSecretsInText(v)).toBe(v),
  );

  it.each(["hocvien@example.com", "a@b.co.uk"])("%s -> vẫn phải redact (không sửa hỏng chiều kia)", (v) =>
    expect(redactSecretsInText(v)).not.toContain("@"),
  );

  // 2) JWT có đoạn thứ ba NGẮN: nhánh 3-đoạn hỏng, nhánh 2-đoạn bị guard chặn
  it("JWT `A(24).B(24).C(5)` -> A và B KHÔNG được đi nguyên văn", () => {
    const out = redactSecretsInText(`${r(24, "a")}.${r(24, "b")}.${r(5, "c")}`);
    expect(out).not.toContain(r(24, "a"));
    expect(out).not.toContain(r(24, "b"));
  });

  it("token `alg:none` (header 19 ký tự, dưới ngưỡng 20 cũ) -> vẫn redact", () => {
    const out = redactSecretsInText(`eyJhbGciOiJub25lIn0.${r(40, "p")}.`);
    expect(out).not.toContain(r(40, "p"));
  });

  // 3) path segment: chỉ redact đoạn CUỐI, không ăn thư mục con
  it.each([
    "at apps/api/src/modules/verify/dto/login.dto.ts:9",
    "at src/reset/handlers/reset.handler.ts:3",
    "at src/push/queue/push.worker.ts:11",
  ])("%s -> GIỮ NGUYÊN (thư mục con không phải token)", (v) => expect(redactSecretsInText(v)).toBe(v));

  it.each(["GET /reset/abc123", "POST /api/push/TOK9", "/verify/XYZ"])(
    "%s -> vẫn redact khi đoạn đó là ĐOẠN CUỐI",
    (v) => expect(redactSecretsInText(v)).toContain("[REDACTED]"),
  );
});

describe("kiểm kê trước khi sang phase mới — 3 lỗ tự tìm ra và đã bịt", () => {
  const K = "SECRETXYZ";

  it.each([
    ["URL percent-encoded", `https%3A%2F%2Fs.test%2Fpush%2F${K}`],
    ["Authorization: Token", `Authorization: Token ${K}`],
    ["Basic auth", `Basic ${K}`],
    ["ApiKey", `ApiKey ${K}`],
    ["/auth/<token> tương đối", `GET /auth/${K}`],
    ["/token/<token>", `/token/${K}`],
    ["/session/<id>", `/session/${K}`],
  ])("%s -> phải bịt", (_n, v) => expect(redactSecretsInText(v)).not.toContain(K));

  it.each([
    "at apps/api/src/modules/auth/auth.service.ts:88",
    "at apps/api/src/modules/auth/dto/login.dto.ts:12",
    "at src/session/session.store.ts:4",
    "at src/token/token.repository.ts:19",
  ])("%s -> KHÔNG được phá (đưa auth/token/session lại vẫn an toàn nhờ 2 lớp chặn)", (v) =>
    expect(redactSecretsInText(v)).toBe(v),
  );
});
