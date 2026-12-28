// redactSecretsInText() — redact NỘI DUNG chuỗi tự do (message lỗi, stack
// trace). Khác bản chất với `redactSensitiveFields` cùng package: cái kia
// match theo TÊN KHOÁ của object, cái này match theo HÌNH DẠNG của chuỗi.
// Hai thứ bổ sung nhau, không thay thế nhau.
//
// (Lịch sử, giữ lại vì nó là bài học) Bộ pattern này TỪNG bị nhân đôi ở
// `apps/worker/src/runtime/retry.ts` vì `.ai/PLAN-worker-phase0.md` §1.1 chốt
// "worker không phụ thuộc @hnca/shared". Nợ đó được ghi bằng COMMENT, và
// comment KHÔNG ngăn được gì: trong cùng một ngày bản worker thiếu pattern
// `redis://` ⇒ mật khẩu Redis rò lên GlitchTip. Panda đảo quyết định
// 2026-08-31; giờ chỉ còn MỘT bản ở đây, và có test khoá worker không được
// chép lại (`observability.spec.ts`).
//
// Best-effort — KHÔNG đảm bảo bắt hết mọi dạng bí mật có thể lọt vào message
// lỗi. Đây là hàng rào phòng thủ bổ sung, KHÔNG thay thế kỷ luật "không bao
// giờ đưa giá trị nhạy cảm thật vào Error.message" ở tầng gọi.

const REDACTED = "[REDACTED]";

/**
 * Hạ mọi URL tuyệt đối trong văn bản xuống ORIGIN.
 *
 * Trước đây hàm này chỉ nằm trong hai scrubber Sentry, nên đường §11.2
 * (`redactErrorMessage` -> `dead_letter_metadata.last_error_message`, GHI
 * THẲNG VÀO DB) KHÔNG có nó: `https://api.telegram.org/bot<TOKEN>/sendMessage`
 * đi nguyên văn vào cột đó. Đúng lỗ "token trong path" đã bịt cho GlitchTip
 * mà vẫn mở ở đích đến kia — review Opus chỉ ra.
 * Đưa vào đây để MỌI đường tiêu thụ đều được phủ, không phải nhớ gắn thủ công.
 */
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>)]+/gi;

/**
 * URL đã percent-encode: `https%3A%2F%2Fs.test%2Fpush%2F<TOKEN>`.
 *
 * Xuất hiện khi một URL bị nhét vào query param của URL khác, hoặc khi lỗi
 * đi qua một lớp encode. `URL_IN_TEXT` đòi `://` literal nên không thấy.
 * Đây là CHIỀU MÃ HOÁ, cùng họ với ca `postgresql:\/\/` đã sửa.
 * Bắt theo hình dạng `<scheme>%3A%2F%2F...` rồi bỏ phần sau host.
 */
const URL_PERCENT_ENCODED = /[a-z][a-z0-9+.-]{1,15}%3A%2F%2F[^\s"'<>]{0,512}/gi;

function sanitizeUrlsInText(text: string): string {
  const withoutEncoded = text.replace(URL_PERCENT_ENCODED, (u) => {
    const host = u.split("%2F")[2] ?? "";
    return `${u.slice(0, u.indexOf("%3A"))}%3A%2F%2F${host}%2F[REDACTED-PATH]`;
  });
  return withoutEncoded.replace(URL_IN_TEXT, (u) => {
    try {
      return new URL(u).origin + "/[REDACTED-PATH]";
    } catch {
      return "[REDACTED-URL]";
    }
  });
}

/**
 * Redact đoạn path ĐỨNG SAU một đoạn có tên tố cáo: `/reset/<token>`,
 * `/api/push/<token>`, `/invite/<code>`...
 *
 * Finding review: `GET /reset/abc123 failed` lọt hoàn toàn — URL tương đối
 * nên bộ dọn URL không thấy, `abc123` quá ngắn/vô hình dạng cho mọi pattern,
 * và nó không phải query param nên lớp `?token=` cũng không chạm.
 *
 * Đây là lần thứ BA áp cùng một nguyên tắc "TÊN nói lên bản chất khi GIÁ TRỊ
 * thì không" — trước đó là tên khoá của object, rồi tên query param, giờ là
 * tên đoạn path. Không phải whack-a-mole: cùng một luật, ba vật mang khác nhau.
 *
 * Khớp ĐÚNG CẢ ĐOẠN, không phải chuỗi con — nếu không thì `/keyboard/x` cũng
 * dính. Và đường dẫn file trong stack trace (`apps/worker/src/...`) KHÔNG có
 * đoạn nào trong danh sách nên đi qua nguyên vẹn, không phá chẩn đoán.
 */
const SENSITIVE_PATH_SEGMENTS = new Set([
  "reset", "invite", "invites", "verify", "confirm", "activate", "unsubscribe", "push",
  // `auth` đưa LẠI (đã bỏ ở vòng trước vì phá `modules/auth/auth.service.ts`).
  // Giờ AN TOÀN nhờ HAI lớp chặn thêm sau đó: (a) chỉ redact đoạn CUỐI của
  // path, nên `modules/auth/dto/...` không dính; (b) bỏ qua đoạn có dấu chấm,
  // nên `auth/auth.service.ts` không dính. Có test cho cả hai chiều.
  "auth", "token", "session",
]);
function redactSensitivePathSegments(text: string): string {
  const isSegChar = (c: string) => c !== "/" && c !== "?" && c !== "#" && c !== "&" && !/\s/.test(c) && c !== '"' && c !== "'" && c !== "<" && c !== ">";
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "/") {
      out += text[i];
      i++;
      continue;
    }
    let j = i + 1;
    while (j < text.length && isSegChar(text[j]!)) j++;
    const seg = text.slice(i + 1, j);
    if (SENSITIVE_PATH_SEGMENTS.has(seg.toLowerCase()) && text[j] === "/") {
      let k = j + 1;
      while (k < text.length && isSegChar(text[k]!)) k++;
      // Bỏ DẤU CÂU ở cuối trước khi xét: `/reset/abc123.` cuối câu thì dấu
      // chấm đó là chấm câu, KHÔNG phải phần mở rộng tên file. Bản đầu không
      // bỏ nên lớp chặn "có dấu chấm = tên file" bắt nhầm và BỎ QUA redact —
      // mà message lỗi kết thúc bằng dấu chấm là chuyện thường. Fuzz "nhiều
      // secret một chuỗi" tìm ra.
      let end = k;
      while (end > j + 1 && ".,;:)]".includes(text[end - 1]!)) end--;
      const next = text.slice(j + 1, end);
      // Lớp chặn thứ hai: đoạn có DẤU CHẤM Ở GIỮA gần như luôn là tên file
      // (`auth.service.ts`), token thì gần như không bao giờ. Giữ để một thư
      // mục trùng tên thêm sau này cũng không phá stack trace.
      // Chỉ redact khi đoạn đó là đoạn CUỐI của path (không có `/` theo sau).
      // Token gần như luôn đứng cuối; đường dẫn mã nguồn thì còn đi tiếp.
      // Không có luật này thì `apps/api/src/modules/verify/dto/login.dto.ts`
      // -> `.../verify/[REDACTED]/login.dto.ts` (lớp chặn tên file không cứu
      // được vì `dto` không có dấu chấm). Các module `verify`/`reset`/`push`/
      // `confirm` đều CÓ THẬT trong repo.
      const terminal = end >= text.length || text[end] !== "/";
      if (end > j + 1 && terminal && !next.includes(".")) {
        out += `/${seg}/${REDACTED}`;
        i = end;
        continue;
      }
    }
    out += "/";
    i++;
  }
  return out;
}

/**
 * Redact GIÁ TRỊ của query param có TÊN nhạy cảm, ở bất kỳ đâu trong văn bản.
 *
 * Bắt được ca `GET /reset?token=abc123` — URL TƯƠNG ĐỐI nên bộ dọn URL (chỉ
 * nhận `http(s)://`) không thấy, còn `abc123` thì quá ngắn/vô hình dạng cho
 * mọi pattern khác. Đây là lớp bắt theo TÊN THAM SỐ, song song với lớp bắt
 * theo tên khoá của object — cùng một ý: tên nói lên bản chất khi giá trị
 * thì không. Giữ lại tên tham số để còn đọc được luồng.
 *
 * QUÉT TAY, KHÔNG REGEX — và đây là lần thứ BA trong cùng nhánh phải học lại
 * bài này. Bản regex đầu `[?&][\w-]*(?:token|key|...)[\w-]*=` có `*` chồng
 * lấn hai bên keyword ⇒ backtracking bậc hai: `?keykeykey...` (không có `=`)
 * mất 4,9 GIÂY cho 80k ký tự, đủ treo event loop TRONG LÚC XỬ LÝ LỖI.
 * Trước đó regex JWT và regex email đã hỏng đúng kiểu này.
 * → Luật rút ra: hễ cần "quét một đoạn rồi ĐÒI một ký tự literal theo sau"
 *   thì regex sẽ quay lui bậc hai. Viết vòng lặp, đẩy con trỏ tiến, xong.
 *
 * Trần 128 cho TÊN tham số giữ cho trường hợp xấu nhất là O(128·n): tên
 * param thật không bao giờ dài thế, và không chặn thì `????...?aaaa` lại
 * thành bậc hai.
 */
const MAX_PARAM_NAME = 128;
/**
 * Tên query param nhạy cảm — khớp TỪ TRỌN, không phải chuỗi con.
 *
 * Bản đầu dùng `includes` với mảnh trần `auth`/`key`/`sig`, nên `?author=nam`,
 * `?monkey=1`, `?design=modern` đều bị redact. Mà file anh em
 * (`observability.ts`) lại ghi rõ "KHÔNG dùng 'auth' trần vì nó khớp cả
 * 'author'" — hai danh sách cùng họ, hai luật NGƯỢC NHAU. Review chỉ ra.
 * Tách từ (hiểu cả snake_case lẫn camelCase) rồi so bằng, giống `isUrlKey`.
 */
const SENSITIVE_PARAM_WORDS = new Set([
  "token", "tokens", "secret", "secrets", "password", "passwd", "pwd", "key", "keys",
  "apikey", "sig", "signature", "auth", "credential", "credentials", "session", "sid",
]);

function isSensitiveParamName(name: string): boolean {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .some((w) => SENSITIVE_PARAM_WORDS.has(w));
}

function redactSensitiveQueryParams(text: string): string {
  const isNameChar = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === "-";
    // `#` kết thúc query string (bắt đầu fragment) — thiếu nó thì `?token=a#frag`
  // nuốt luôn fragment, redact quá tay.
  const isValueEnd = (c: string) => c === "&" || c === "#" || c === '"' || c === "'" || c === "<" || c === ">" || /\s/.test(c);

  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch !== "?" && ch !== "&") {
      out += ch;
      i++;
      continue;
    }
    let j = i + 1;
    while (j < text.length && j - i - 1 < MAX_PARAM_NAME && isNameChar(text[j]!)) j++;
    if (j > i + 1 && text[j] === "=" && isSensitiveParamName(text.slice(i + 1, j))) {
      let k = j + 1;
      while (k < text.length && !isValueEnd(text[k]!)) k++;
      out += text.slice(i, j + 1) + REDACTED;
      i = k; // đẩy con trỏ QUA giá trị — không quay lui
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}


const SECRET_PATTERNS: RegExp[] = [
  // Provider API keys may appear in upstream error text. Keep the surrounding
  // diagnostic text while replacing only the credential-shaped value.
  /\bsk-ant-[a-z]+\d{2}-[A-Za-z0-9_-]{20,}/g,
  /\bsk-(?:proj-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{20,})/g,
  // BẤT KỲ lược đồ auth nào, không chỉ `Bearer`. Đo thật:
  // `Authorization: Token <X>` lọt hoàn toàn vì pattern cũ chỉ có Bearer.
  // Liệt kê lược đồ là whack-a-mole -> bắt theo TIÊU ĐỀ `Authorization:`,
  // cộng các lược đồ hay đứng một mình.
  /Authorization\s*[:=]\s*\S+(?:\s+\S+)?/gi,
  /\b(?:Bearer|Token|Basic|Digest|ApiKey|API-Key)\s+\S+/gi,
  // BẤT KỲ lược đồ nào mang `user:pass@` — không liệt kê từng cái.
  // Bản trước chỉ có `postgres(ql)` và `redis(s)`, nên `mysql://`,
  // `mongodb://`, `amqp://`, `mssql://`, `smtp://` đều rò. Liệt kê lược đồ
  // là whack-a-mole; hình dạng `<scheme>://user:pass@` mới là thứ cần bắt.
  //
  // `(?:\\?\/){2}` — chấp nhận CẢ `//` LẪN `\/\/`: một Error bị
  // `JSON.stringify` (rất thường gặp khi driver bọc lỗi, hoặc khi lỗi đi qua
  // `extra`) biến `postgresql://` thành `postgresql:\/\/`, và pattern cũ
  // KHÔNG khớp ⇒ mật khẩu DB đi NGUYÊN VĂN. Đúng sự cố gốc, chỉ khác một lớp
  // escape. Đây là CHIỀU THỨ TƯ — MÃ HOÁ/BIẾN DẠNG — mà ba chiều trước
  // (vị trí × hình dạng × số lượng) không chạm tới. Review Opus tìm ra.
  // KHÔNG có `\b` ở đầu — có thì `yyyy...postgresql://` không khớp (giữa `y`
  // và `p` không phải ranh giới từ), và đó CHÍNH LÀ ca test biên đang canh:
  // chuỗi dài dính liền connection string. Thêm `\b` là tự tạo lại đúng lỗ
  // rò biên đã sửa ở vòng trước — test bắt được ngay khi tôi vừa thêm.
  /[a-z][a-z0-9+.-]{1,15}:(?:\\?\/){2}[^@\s"'<>]{1,256}@/gi,
  /\b\d{9,16}\b/g, // chuỗi số dài kiểu account/card (phủ luôn sđt VN 10 số)
  // Email — PII học viên (§6.3). Thêm 2026-08-31 theo finding review vòng 4:
  // PII nằm trong CHUỖI TỰ DO (vd message "user hocvien@x.com not found")
  // không có tên khoá nào tố cáo, nên chỉ pattern mới bắt được.
  // ⚠️ ĐỘ DÀI BỊ CHẶN CÓ CHỦ ĐÍCH — không phải làm cho đẹp.
  // Bản đầu `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}` bị
  // CATASTROPHIC BACKTRACKING: gặp chuỗi dài không có `@` (rất thường gặp
  // trong message lỗi của driver), engine thử lại từ MỌI vị trí bắt đầu ⇒
  // O(n²). Đo thật: 829ms cho 20k ký tự, 13.2 GIÂY cho 80k — đủ để CHẶN
  // EVENT LOOP của worker, tức là lớp giám sát tự làm treo app nó canh.
  // Phát hiện bởi review độc lập codex/sol vòng 6; truncate 500 ký tự của
  // §11.2 KHÔNG cứu được vì nó chạy SAU redact.
  // Bản này: chặn local ≤64 / mỗi nhãn domain ≤63 (đúng giới hạn RFC), và
  // tách dấu chấm thành phân cách tường minh thay vì nhét `.` vào character
  // class — bỏ luôn chỗ nhập nhằng thứ hai. Đo lại: 6ms / 25ms.
  // Nhãn CUỐI phải là CHỮ. Bản trước cho phép nhãn cuối là số nên
  // `@sentry/node@8.1.2` khớp (`node` @ `8` . `1` . `2`) -> "@sentry/[REDACTED]",
  // `pino@9.5.0` -> "[REDACTED]". Mất thông tin phiên bản trong stack trace /
  // lỗi module-not-found — over-redact lần thứ ba. Review Opus tìm ra.
  /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,3}\.[A-Za-z]{2,24}/g,
];

/**
 * JWT — quét TUYẾN TÍNH, KHÔNG chặn độ dài đoạn.
 *
 * Vì sao không dùng regex: hai bản trước đều sai theo hai hướng ngược nhau.
 *   - `{20,}` không chặn trên -> catastrophic backtracking, 14.7 GIÂY cho
 *     80k ký tự, đủ treo event loop của worker.
 *   - `{20,512}` chặn trên   -> token có đoạn > 512 (rất thường gặp ở IdP
 *     nhiều claim) KHÔNG KHỚP GÌ CẢ, tức là rò còn tệ hơn bản gốc.
 * Cả hai đều do review độc lập (codex/sol vòng 6 rồi vòng 7) chỉ ra. Đổi
 * một lỗ lấy một lỗ không phải sửa.
 *
 * Cách đúng: bỏ hẳn regex có nhập nhằng. `[A-Za-z0-9_-]+` một mình là tuyến
 * tính (một character class, không có literal theo sau ép quay lui). Quét
 * các "đoạn" như vậy, rồi kiểm CẤU TRÚC bằng code thường: ba đoạn liên tiếp,
 * ngăn nhau đúng một dấu chấm, mỗi đoạn ≥20 ký tự.
 */
function redactJwtLike(text: string): string {
  const RUN = /[A-Za-z0-9_-]+/g;
  const runs: Array<{ start: number; end: number }> = [];
  for (let m = RUN.exec(text); m !== null; m = RUN.exec(text)) {
    runs.push({ start: m.index, end: m.index + m[0].length });
  }

  const dotBetween = (x: { end: number }, y: { start: number }) => y.start === x.end + 1 && text[x.end] === ".";
  const longEnough = (r: { start: number; end: number }) => r.end - r.start >= 20;

  // MỘT VÒNG DUY NHẤT.
  //
  // Bản trước chạy HAI vòng nối tiếp (2-đoạn rồi 3-đoạn) trên cùng `cursor`,
  // và vòng sau có chốt `if (a.start < cursor) continue`. Hệ quả: mọi match
  // 3-đoạn nằm TRƯỚC chỗ vòng 2-đoạn đã tiêu thụ đều bị bỏ qua, mà đoạn đó
  // đã được copy nguyên văn sang `out`. Đo thật:
  //   `A.B.C va D.E.`  -> JWT ĐẦU TIÊN (A.B.C) đi ra NGUYÊN VĂN
  //   `A.B.C.`         -> header A lọt
  //   `A.B.C.D.`       -> `A.B.` lọt
  // Regression do chính nhánh 2-đoạn sinh ra. Gộp một vòng thì thứ tự tiêu
  // thụ luôn từ trái sang phải, không còn khe nào.
  //
  // Tại mỗi vị trí: thử 3-đoạn (tham lam, nuốt hết chuỗi nối tiếp) TRƯỚC,
  // rồi mới thử 2-đoạn có dấu chấm đóng (`alg:none`, chữ ký rỗng).
  let out = "";
  let cursor = 0;
  for (let i = 0; i < runs.length; i++) {
    const a = runs[i]!;
    if (a.start < cursor) continue;

    const b = runs[i + 1];
    const c = runs[i + 2];

    if (b && c && dotBetween(a, b) && dotBetween(b, c) && longEnough(a) && longEnough(b) && longEnough(c)) {
      let last = i + 2;
      while (last + 1 < runs.length && dotBetween(runs[last]!, runs[last + 1]!) && longEnough(runs[last + 1]!)) last++;
      out += text.slice(cursor, a.start) + REDACTED;
      cursor = runs[last]!.end;
      i = last;
      continue;
    }

    // 2 đoạn + dấu chấm ĐÓNG.
    //
    // Guard cũ `!(c && c.start === b.end + 1)` giả định "có run kề sau ⇒ đã
    // do nhánh 3-đoạn xử lý". Giả định đó CHỈ ĐÚNG KHI run đó đủ dài:
    // `A(24).B(24).C(5)` -> nhánh 3-đoạn hỏng vì C ngắn, nhánh 2-đoạn bị
    // guard chặn ⇒ A và B đi NGUYÊN VĂN. Phải xét cả `longEnough(c)`.
    //
    // Ngưỡng đoạn ĐẦU hạ xuống 15 (không phải 20): header `{"alg":"none"}`
    // mã hoá base64url ra `eyJhbGciOiJub25lIn0` = 19 ký tự, dưới 20 ⇒ token
    // alg:none lọt nguyên payload. Đây đúng loại token hay gặp trong message
    // lỗi xác thực. Payload vẫn đòi ≥20 nên hình dạng vẫn đủ đặc thù.
    if (
      b && dotBetween(a, b) && a.end - a.start >= 15 && longEnough(b) &&
      text[b.end] === "." && !(c && c.start === b.end + 1 && longEnough(c))
    ) {
      out += text.slice(cursor, a.start) + REDACTED;
      cursor = b.end + 1;
      i += 1;
    }
  }
  return out + text.slice(cursor);
}

/**
 * Trần độ dài ĐẦU RA. Cắt SAU khi đã redact, không phải trước.
 *
 * ⚠️ BẢN ĐẦU CẮT TRƯỚC KHI QUÉT VÀ LÝ LẼ ĐÓ SAI. Tôi viết "cắt bớt là an
 * toàn — bỏ đi thì càng không thể gửi ra ngoài". Sai: cắt có thể XOÁ MẤT DẤU
 * PHÂN CÁCH cần để nhận diện, làm phần CÒN LẠI trở nên vô hình với scrubber.
 * Đo thật (review độc lập chỉ ra, tôi tái hiện được):
 *   - JWT vắt qua mốc, cắt rơi giữa payload -> còn 2 đoạn -> không khớp ->
 *     400 ký tự payload đi NGUYÊN VĂN, không có [REDACTED].
 *   - `postgresql://user:MATKHAU@host` cắt mất chữ `@` -> pattern cần `@`
 *     không khớp -> mật khẩu đi NGUYÊN VĂN.
 * → Luật: cắt ngắn KHÔNG phải thao tác trung tính với bảo mật khi việc nhận
 *   diện phụ thuộc vào ngữ cảnh. Luôn redact trên VĂN BẢN ĐẦY ĐỦ rồi mới cắt.
 *
 * Đổi lại: quét toàn bộ độ dài. Chấp nhận được vì mọi bộ quét ở đây giờ đều
 * tuyến tính (JWT và query param quét tay; các regex còn lại có tiền tố cố
 * định hoặc lượng từ chặn trên). Và nó khôi phục luôn sức phát hiện của bộ
 * test corpus: trước đó trần đầu vào ĐÃ CHE khuyết tật, thêm regex xấu mới mà
 * test vẫn xanh.
 */
const MAX_OUTPUT_LENGTH = 16_384;

export function redactSecretsInText(text: string): string {
  const withoutJwt = redactJwtLike(text);
  const withoutQuery = redactSensitiveQueryParams(withoutJwt);
  const withoutUrls = sanitizeUrlsInText(withoutQuery);
  const withoutPath = redactSensitivePathSegments(withoutUrls);
  const scrubbed = SECRET_PATTERNS.reduce((acc, pattern) => acc.replace(pattern, REDACTED), withoutPath);
  // Cắt ĐẦU RA (đã sạch), không phải đầu vào. Nói RÕ là đã cắt — người đọc
  // log phải biết mình đang xem bản thiếu, không tưởng lỗi chỉ có bấy nhiêu.
  if (scrubbed.length <= MAX_OUTPUT_LENGTH) return scrubbed;
  return `${scrubbed.slice(0, MAX_OUTPUT_LENGTH)}[CẮT BỚT: ${scrubbed.length - MAX_OUTPUT_LENGTH} ký tự]`;
}
