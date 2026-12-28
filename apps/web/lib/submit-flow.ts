/**
 * Luồng nộp bài có file (DR D5, Plan B Task 3) — TÁCH khỏi component, cùng lý do `signOutFlow`
 * (`lib/use-sign-out.ts`): chốt quan trọng nhất ở đây ("PUT lên kho lưu trữ hỏng thì DỪNG, không
 * gọi nộp bài") là thứ khó canh đúng nhất bằng test dựng DOM — phải giả CẢ BA lời gọi mạng (xin
 * upload-intent, PUT R2, nộp bài) cộng render, và một mutation nhỏ (đưa bước nộp vào `finally`,
 * hoặc bỏ qua kết quả PUT) rất dễ lọt qua một bộ test chỉ nhìn màn hình cuối cùng.
 *
 * Ở đây nó là một hàm THUẦN nhận đủ phụ thuộc qua tham số (`SubmitAssignmentFlowDeps`) — canh được
 * bằng `submit-flow.spec.ts` không cần DOM, không cần mạng thật, không cần mock module.
 *
 * BA BƯỚC, ĐÚNG THỨ TỰ — hàm này không hỗ trợ gọi lại giữa chừng, dùng đúng một lượt cho một lần
 * bấm "Nộp bài":
 *  1. Có file ⇒ xin upload-intent (`createUploadIntent`).
 *  2. Có file ⇒ PUT thẳng NỘI DUNG file đó lên `upload_url` bằng `putFile` (tham số tiêm vào, KHÔNG
 *     phải `globalThis.fetch` trực tiếp — production dùng `putFileToR2` bên dưới, test dùng hàm giả).
 *     **`putFile` trả `ok: false`, HOẶC ném lỗi (mạng đứt) ⇒ NÉM NGAY, TUYỆT ĐỐI KHÔNG gọi
 *     `submitAssignment`** — Behaviour Task 3: "upload hỏng giữa chừng không nộp bài nửa vời". Đây
 *     là CHỐT DUY NHẤT của file này; gỡ nó (vd đưa `submitAssignment` vào `finally`, hoặc bỏ qua
 *     kết quả `putFile` khi đã có `upload_id`) làm đúng counterexample plan nêu ("Gọi POST
 *     submissions trong `finally`") thành thật — `submit-flow.spec.ts` khoá bằng đếm số lần
 *     `submitAssignment` được gọi, không chỉ nhìn lỗi ném ra.
 *  3. Gọi `submitAssignment` với `uploadIds` (mảng RỖNG nếu không có file — nộp bằng chữ/link không
 *     cần đụng tới bước 1-2).
 */

/**
 * Ném khi PUT lên kho lưu trữ (R2) không thành công — TÁCH khỏi `ApiError` (`lib/api.ts`) có chủ
 * đích: đây KHÔNG phải lỗi của `/v1/*` (route của chính hnca-api), mà là lỗi của một origin KHÁC
 * (bucket R2), nên không mang `error.code` theo Canonical Error Format. Màn hình phân biệt được hai
 * loại lỗi bằng `instanceof` để chọn đúng câu (`lib/messages.ts`).
 *
 * BAO GỒM CẢ hai đường hỏng — HTTP trả non-2xx VÀ bản thân lời gọi mạng ném (mất mạng giữa chừng).
 * Review remediation B-T3 (finding "network error on PUT shows the generic sentence"): bản đầu chỉ
 * bọc case non-2xx thành `UploadFailedError`; lỗi mạng thật (fetch reject) trồi thẳng ra ngoài dạng
 * `Error` trần, rơi vào nhánh `catch` chung của `AssignmentSection` và hiện câu lỗi CHUNG thay vì câu
 * "chưa nộp bài" đúng ngữ cảnh — SAI, vì cả hai đường đều dừng ở TRƯỚC `submitAssignment` (§ dưới).
 */
export class UploadFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadFailedError";
  }
}

/**
 * Ném khi file bị CHẶN Ở CLIENT trước khi đụng tới mạng — MIME không nằm trong whitelist, hoặc
 * dung lượng vượt trần (xem `ALLOWED_UPLOAD_MIME_TYPES`/`MAX_UPLOAD_SIZE_BYTES` bên dưới). `code`
 * TRÙNG mã lỗi server dùng cho đúng loại từ chối này (`INVALID_MIME_TYPE`/`FILE_SIZE_EXCEEDS_LIMIT`)
 * — để `submitAssignmentErrorMessage` (`lib/messages.ts`) tái dùng ĐÚNG MỘT câu cho cả hai nguồn
 * (client chặn sớm, hoặc server chặn vì client thiếu/lệch whitelist), không có hai câu khác nhau
 * cho cùng một lý do.
 */
export class UploadRejectedError extends Error {
  constructor(
    readonly code: "INVALID_MIME_TYPE" | "FILE_SIZE_EXCEEDS_LIMIT",
    message: string,
  ) {
    super(message);
    this.name = "UploadRejectedError";
  }
}

/**
 * Whitelist MIME — MIRROR đúng `UPLOAD_MIME_EXTENSION`
 * (`apps/api/src/modules/storage/storage.types.ts`, dòng khai `UPLOAD_MIME_EXTENSION`) — server là
 * nguồn thẩm quyền, bảng ở đây chỉ để CHẶN SỚM (đỡ một lượt mạng xin upload-intent cho file chắc
 * chắn bị từ chối). Đổi whitelist ở server mà quên đổi ở đây thì client chặn OAN một MIME server vừa
 * mở thêm — fail-closed, chấp nhận được, vì server luôn là bên quyết định cuối cùng
 * (`createAssignmentUploadIntent`/`submitAssignment` vẫn gọi thật, lỗi server vẫn được map đúng câu).
 */
export const ALLOWED_UPLOAD_MIME_TYPES: ReadonlySet<string> = new Set([
  "application/pdf",
  "application/zip",
  "application/json",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/heic",
  "image/heif",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

/**
 * Giá trị `accept` của ô chọn file: các MIME trong whitelist cộng đuôi `.heic`/`.heif`, vì một số trình duyệt
 * không gắn MIME cho ảnh HEIC và chỉ khớp bộ lọc của hộp chọn file theo đuôi.
 */
export const UPLOAD_FILE_ACCEPT: string = [...ALLOWED_UPLOAD_MIME_TYPES, ".heic", ".heif"].join(",");

/** MIME suy từ đuôi file, chỉ dùng khi trình duyệt để `File.type` rỗng (hay gặp với `.heic`/`.heif` trên Chrome và Windows). */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};

/**
 * MIME dùng để xin vé, kiểm whitelist và đặt `Content-Type` khi PUT: `File.type` nếu trình duyệt có báo, nếu rỗng
 * thì suy từ đuôi tên file (không phân biệt hoa thường); đuôi lạ ⇒ chuỗi rỗng, nằm ngoài whitelist.
 */
export function resolveUploadMime(file: Pick<File, "name" | "type">): string {
  if (file.type !== "") return file.type;
  const dot = file.name.lastIndexOf(".");
  return dot < 0 ? "" : (MIME_BY_EXTENSION[file.name.slice(dot + 1).toLowerCase()] ?? "");
}

/**
 * MIRROR `MAX_UPLOAD_SIZE_BYTES` (`apps/api/src/modules/storage/storage.service.ts`, dòng
 * `const MAX_UPLOAD_SIZE_BYTES = 26214400;`) — 25 MiB (`26214400 = 25 * 1024 * 1024`).
 */
export const MAX_UPLOAD_SIZE_BYTES = 26214400;

export interface SubmitAssignmentFlowInput {
  /** `File` của DOM thật — `null` = không nộp file (chỉ chữ/link). ĐÚNG MỘT file (không multi-file — Plan B Task 3 Behaviour: "Form nộp: chữ, link, file", số ít). */
  readonly file: File | null;
  readonly submissionText: string | null;
  readonly externalUrl: string | null;
  /**
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — lớp học viên đang nộp bài. BẮT BUỘC
   * (không optional): một học viên có thể có hai enrollment active cùng giáo trình (lớp live +
   * lớp tự học), web LUÔN biết `cohortId` từ URL trang buổi (`/lop-cua-toi/:cohortId/...`) nên
   * không có lý do bỏ trống — server dùng field này để chọn ĐÚNG lớp thay vì đoán bằng luật tất
   * định (chỉ áp dụng cho bot/client cũ).
   */
  readonly cohortId: number;
}

export interface SubmitAssignmentFlowDeps<TResult> {
  readonly createUploadIntent: (meta: {
    file_name: string;
    mime_type: string;
    size_bytes: number;
    cohort_id: number;
  }) => Promise<{ upload_id: string; upload_url: string }>;
  /**
   * PUT thẳng NỘI DUNG file lên `uploadUrl` — TIÊM VÀO qua tham số (không đọc `globalThis.fetch`
   * trực tiếp trong file này) để test không cần mạng thật. `mimeType` là THAM SỐ RIÊNG (không đọc
   * lại `file.type` bên trong) — ĐÚNG giá trị vừa gửi cho `createUploadIntent` ở bước trước, một
   * nguồn duy nhất, không có đường nào để hai bước gửi lệch `Content-Type`/`mime_type`.
   *
   * Trả `{ ok, status }` khi có phản hồi HTTP (kể cả non-2xx); NÉM khi bản thân lời gọi mạng thất
   * bại (mất mạng) — `submitAssignmentFlow` bọc CẢ HAI đường thành `UploadFailedError` (§ dưới).
   */
  readonly putFile: (uploadUrl: string, file: File, mimeType: string) => Promise<{ ok: boolean; status: number }>;
  readonly submitAssignment: (body: {
    uploadIds: string[];
    submissionText?: string;
    externalUrl?: string;
    cohort_id: number;
  }) => Promise<TResult>;
}

export async function submitAssignmentFlow<TResult>(
  input: SubmitAssignmentFlowInput,
  deps: SubmitAssignmentFlowDeps<TResult>,
): Promise<TResult> {
  let uploadIds: string[] = [];

  if (input.file !== null) {
    const mimeType = resolveUploadMime(input.file);

    // CHẶN SỚM Ở CLIENT — TRƯỚC bất kỳ lời gọi mạng nào (review remediation B-T3: "rejected locally
    // ⇒ no upload-intents call"). Thứ tự MIME trước, dung lượng sau — không quan trọng thứ tự giữa
    // hai cái này (không có input nào vi phạm CẢ HAI mà cần phân biệt "cái nào báo trước").
    if (!ALLOWED_UPLOAD_MIME_TYPES.has(mimeType)) {
      throw new UploadRejectedError(
        "INVALID_MIME_TYPE",
        `Định dạng file "${mimeType || "không xác định"}" không được hỗ trợ.`,
      );
    }
    if (input.file.size > MAX_UPLOAD_SIZE_BYTES) {
      throw new UploadRejectedError(
        "FILE_SIZE_EXCEEDS_LIMIT",
        `File ${input.file.size} byte vượt quá trần ${MAX_UPLOAD_SIZE_BYTES} byte.`,
      );
    }

    const intent = await deps.createUploadIntent({
      file_name: input.file.name,
      mime_type: mimeType,
      size_bytes: input.file.size,
      cohort_id: input.cohortId,
    });

    let put: { ok: boolean; status: number };
    try {
      put = await deps.putFile(intent.upload_url, input.file, mimeType);
    } catch (err) {
      // Mất mạng GIỮA CHỪNG PUT — cùng chốt "dừng, không nộp bài" như case non-2xx bên dưới, gộp
      // làm MỘT loại lỗi (`UploadFailedError`) để `AssignmentSection` hiện ĐÚNG MỘT câu cho cả hai.
      throw new UploadFailedError(
        `Tải file lên kho lưu trữ không thành công (mất kết nối: ${err instanceof Error ? err.message : String(err)}).`,
      );
    }
    if (!put.ok) {
      // CHỐT DUY NHẤT của file này — xem docstring đầu file. `return`/tiếp tục ở đây thay vì `throw`
      // là đúng hình dạng counterexample plan nêu.
      throw new UploadFailedError(
        `Tải file lên kho lưu trữ không thành công (máy chủ lưu trữ trả ${put.status}).`,
      );
    }
    uploadIds = [intent.upload_id];
  }

  return deps.submitAssignment({
    uploadIds,
    submissionText: input.submissionText ?? undefined,
    externalUrl: input.externalUrl ?? undefined,
    cohort_id: input.cohortId,
  });
}

/**
 * Bản triển khai THẬT dùng ở production — PUT bằng `globalThis.fetch`. Test của
 * `submitAssignmentFlow` KHÔNG dùng hàm này (đó chính xác là lý do `putFile` là tham số, không phải
 * lời gọi cứng trong thân hàm trên).
 *
 * `credentials: "omit"` — review remediation B-T3: `uploadUrl` là link R2 PRESIGNED (một origin
 * KHÁC hnca-api hoàn toàn), chữ ký nằm nguyên trong query string. Không có lý do gửi cookie của
 * origin hiện tại kèm theo; mặc định `fetch` (`"same-origin"`) vô hại ở phần lớn trình duyệt vì R2
 * khác origin nên cookie vốn không gửi, nhưng khai TƯỜNG MINH `"omit"` để không phụ thuộc vào suy
 * luận "khác origin thì tự động an toàn" — cùng tinh thần §2.2 (one-origin) không được đảo ngược
 * ngầm định cho lời gọi RA NGOÀI hnca-api.
 *
 * `Content-Type` dùng ĐÚNG `mimeType` được truyền vào (không đọc lại `file.type`) — cùng giá trị đã
 * gửi cho `createUploadIntent` (`submitAssignmentFlow` truyền chung MỘT biến `mimeType` cho cả hai
 * lời gọi, xem trên).
 *
 * Không ném khi HTTP trả non-2xx (trả `ok: false` để `submitAssignmentFlow` tự xử theo chốt trên);
 * CÓ ném khi bản thân `fetch` reject (mất mạng) — `submitAssignmentFlow` bọc lỗi đó thành
 * `UploadFailedError` (§ trên), đúng "PUT hỏng thì dừng" dù hỏng theo kiểu nào.
 */
export async function putFileToR2(
  uploadUrl: string,
  file: File,
  mimeType: string,
): Promise<{ ok: boolean; status: number }> {
  const res = await fetch(uploadUrl, {
    method: "PUT",
    credentials: "omit",
    headers: { "Content-Type": mimeType },
    body: file,
  });
  return { ok: res.ok, status: res.status };
}
