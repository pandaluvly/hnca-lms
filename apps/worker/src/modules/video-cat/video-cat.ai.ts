// Hỏi Gemini (REST `generateContent`, JSON theo schema) mốc mở lớp và mốc chào cuối buổi trong lời thoại đầu/cuối của bản
// ghi. Chỉ gửi lời thoại 20 phút đầu, 20 phút cuối và giờ lớp dự kiến. Câu trả lời chỉ được dùng ở dạng số giây đã
// kiểm lại với các cue đã gửi (người gọi kiểm); chữ AI viết không bao giờ được lưu, log hay gửi đi.
//
// Lỗi ném `AiError` với mã ngắn cố định (không chứa nội dung trả về).

import type { MucChacChan } from "@hnca/shared";

export class AiError extends Error {
  constructor(readonly code: string) {
    super(`video cat ai: ${code}`);
    this.name = "AiError";
  }
}

export interface MocAi {
  readonly giay: number | null;
  readonly chacChan: MucChacChan;
}

export interface KetQuaAi {
  readonly dau: MocAi;
  readonly cuoi: MocAi;
}

export interface DauVaoAi {
  /** Lời thoại phần đầu, mỗi dòng `[giây] chữ`, giây tính từ đầu file phần đầu. */
  readonly loiThoaiDau: string;
  /** Lời thoại phần cuối, giây tính từ đầu file phần cuối. */
  readonly loiThoaiCuoi: string;
  /** Giờ lớp dự kiến bắt đầu, giây tính từ đầu file phần đầu (có thể âm nếu bắt đầu ghi muộn). `null` = không biết. */
  readonly gioBatDauDuKienGiay: number | null;
  readonly thoiLuongDuKienPhut: number;
}

export type TimMocAi = (input: DauVaoAi, signal: AbortSignal) => Promise<KetQuaAi>;

const CHAC_CHAN: readonly MucChacChan[] = ["cao", "trung_binh", "thap"];

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    moc_dau: {
      type: "OBJECT",
      properties: { giay: { type: "INTEGER", nullable: true }, chac_chan: { type: "STRING", enum: CHAC_CHAN } },
      required: ["giay", "chac_chan"],
    },
    moc_cuoi: {
      type: "OBJECT",
      properties: { giay: { type: "INTEGER", nullable: true }, chac_chan: { type: "STRING", enum: CHAC_CHAN } },
      required: ["giay", "chac_chan"],
    },
  },
  required: ["moc_dau", "moc_cuoi"],
} as const;

export function dungPrompt(input: DauVaoAi): string {
  const gio =
    input.gioBatDauDuKienGiay === null
      ? "Không rõ giờ lớp bắt đầu so với lúc bắt đầu ghi."
      : `Theo lịch, lớp bắt đầu ở khoảng giây ${Math.round(input.gioBatDauDuKienGiay)} của phần đầu và kéo dài khoảng ${input.thoiLuongDuKienPhut} phút.`;
  return [
    "Đây là lời thoại tự động của bản ghi Zoom một buổi học trực tuyến bằng tiếng Việt.",
    "Trước giờ học và sau giờ học, bản ghi có thể có đoạn người dẫn và giảng viên nói chuyện riêng, kiểm tra âm thanh hoặc chờ học viên vào.",
    "Nhiệm vụ: tìm (1) câu mở đầu buổi học — lúc người dẫn hoặc giảng viên chào cả lớp hoặc bắt đầu vào nội dung buổi học;",
    "và (2) câu kết thúc buổi học — lời chào hoặc cảm ơn cả lớp ở cuối buổi, sau đó chỉ còn nói chuyện riêng hoặc im lặng.",
    gio,
    "Mỗi dòng có dạng [giây] lời nói. Trả về đúng số giây ở đầu dòng của câu tìm được, không tự tính số giây khác.",
    "Không tìm thấy thì trả giay = null. chac_chan: cao khi rõ ràng; trung_binh khi có vài ứng viên; thap khi đoán.",
    "",
    "=== LỜI THOẠI PHẦN ĐẦU (20 phút đầu) ===",
    input.loiThoaiDau || "(không có lời thoại)",
    "",
    "=== LỜI THOẠI PHẦN CUỐI (20 phút cuối) ===",
    input.loiThoaiCuoi || "(không có lời thoại)",
  ].join("\n");
}

function docMoc(value: unknown): MocAi {
  if (typeof value !== "object" || value === null) throw new AiError("ai_bad_json");
  const record = value as { giay?: unknown; chac_chan?: unknown };
  const chacChan = CHAC_CHAN.find((item) => item === record.chac_chan);
  if (!chacChan) throw new AiError("ai_bad_json");
  if (record.giay === null || record.giay === undefined) return { giay: null, chacChan };
  if (typeof record.giay !== "number" || !Number.isFinite(record.giay) || record.giay < 0) throw new AiError("ai_bad_json");
  return { giay: Math.floor(record.giay), chacChan };
}

export function docKetQuaAi(text: string): KetQuaAi {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AiError("ai_bad_json");
  }
  if (typeof parsed !== "object" || parsed === null) throw new AiError("ai_bad_json");
  const record = parsed as { moc_dau?: unknown; moc_cuoi?: unknown };
  return { dau: docMoc(record.moc_dau), cuoi: docMoc(record.moc_cuoi) };
}

export function createGeminiTimMoc(options: { apiKey: string; model: string; fetchImpl?: typeof fetch }): TimMocAi {
  const fetchImpl = options.fetchImpl ?? fetch;
  return async (input, signal) => {
    let response: Response;
    try {
      response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": options.apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: dungPrompt(input) }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA },
        }),
        signal,
      });
    } catch {
      throw new AiError(signal.aborted ? "ai_timeout" : "ai_network");
    }
    if (!response.ok) throw new AiError(`ai_http_${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new AiError("ai_bad_json");
    }
    const text = (body as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> })?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== "string") throw new AiError("ai_empty");
    return docKetQuaAi(text);
  };
}
