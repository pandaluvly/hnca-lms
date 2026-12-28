// Task 1b · N-1: phủ test cho hai hồi quy của callApi (SPEC-cross-core-bot §7.4-7.5)
//  - Hàng 1: ok:true mà thiếu `result` ⇒ ném TelegramGatewayError, KHÔNG trả undefined.
//  - Hàng 2: TelegramApiError phải mang statusCode / telegramErrorCode / description thật.
// Không cần mạng: TelegramHttpClientOptions.fetchFn cho phép stub toàn bộ tầng HTTP.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TelegramHttpClient } from "./telegram-client.js";
import {
  TelegramApiError,
  TelegramGatewayError,
  TelegramRateLimitError,
} from "../errors/telegram-error.js";

/** Stub fetch trả về một body JSON + HTTP status cho trước. */
function stubFetch(status: number, body: unknown): typeof fetch {
  return (async () =>
    ({
      status,
      json: async () => body,
    }) as unknown as Response) as unknown as typeof fetch;
}

/** Stub fetch ném lỗi mạng (nhánh catch của callApi). */
function throwingFetch(err: unknown): typeof fetch {
  return (async () => {
    throw err;
  }) as unknown as typeof fetch;
}

function makeClient(fetchFn: typeof fetch): TelegramHttpClient {
  return new TelegramHttpClient({ botToken: "TEST:TOKEN", fetchFn });
}

describe("Task 1b N-1: TelegramHttpClient.callApi", () => {
  describe("Acceptance hàng 1 — ok:true nhưng thiếu `result`", () => {
    it("getChatMember: ok:true không kèm result ⇒ ném TelegramGatewayError, KHÔNG trả undefined", async () => {
      const client = makeClient(stubFetch(200, { ok: true }));

      // Phá lại (return json.result as T) ⇒ resolve undefined ⇒ assert.rejects đỏ.
      await assert.rejects(
        () => client.getChatMember({ chat_id: -100123, user_id: 42 }),
        (err: unknown) => {
          assert.ok(
            err instanceof TelegramGatewayError,
            `Phải là TelegramGatewayError, nhận: ${String(err)}`
          );
          assert.match(String((err as Error).message), /getChatMember/);
          assert.match(String((err as Error).message), /result/);
          return true;
        }
      );
    });

    it("hệ quả thật: caller đọc member.status không bao giờ nhận undefined ⇒ không sinh TypeError ⇒ không dead-letter", async () => {
      const client = makeClient(stubFetch(200, { ok: true }));

      let member: { status?: string } | undefined;
      let caught: unknown;
      try {
        member = await client.getChatMember({ chat_id: -100123, user_id: 42 });
      } catch (err) {
        caught = err;
      }

      assert.equal(member, undefined, "Không có giá trị trả về vì đã ném lỗi");
      assert.ok(
        caught instanceof TelegramGatewayError && !(caught instanceof TypeError),
        "Lỗi phải có ngữ nghĩa (TelegramGatewayError), không phải TypeError do đọc thuộc tính của undefined"
      );
    });

    it("ok:true kèm result hợp lệ vẫn trả đúng payload (không chặn nhầm luồng bình thường)", async () => {
      const client = makeClient(
        stubFetch(200, { ok: true, result: { status: "administrator", user: { id: 42 } } })
      );

      const member = await client.getChatMember({ chat_id: -100123, user_id: 42 });
      assert.equal(member.status, "administrator");
    });

    it("ok:true với result là `false` (giá trị falsy hợp lệ) KHÔNG bị coi là thiếu result", async () => {
      const client = makeClient(stubFetch(200, { ok: true, result: false }));

      const ok = await client.banChatMember({ chat_id: -100123, user_id: 42 });
      assert.equal(ok, false, "result:false là phản hồi hợp lệ của Telegram, không được ném lỗi");
    });
  });

  describe("Acceptance hàng 2 — TelegramApiError mang metadata thật", () => {
    it("nhánh !json.ok: statusCode / telegramErrorCode / description đều có giá trị, không undefined", async () => {
      const client = makeClient(
        stubFetch(400, {
          ok: false,
          error_code: 400,
          description: "Bad Request: chat not found",
        })
      );

      // Phá lại (bỏ đối số `extra`) ⇒ cả ba assert dưới đây đỏ vì nhận undefined.
      await assert.rejects(
        () => client.sendMessage({ chat_id: -100123, text: "hi" }),
        (err: unknown) => {
          assert.ok(err instanceof TelegramApiError, `Phải là TelegramApiError, nhận: ${String(err)}`);
          const apiErr = err as TelegramApiError;
          assert.equal(apiErr.statusCode, 400, "statusCode phải là HTTP status thật (400)");
          assert.equal(
            apiErr.telegramErrorCode,
            400,
            "telegramErrorCode phải lấy từ json.error_code (400)"
          );
          assert.equal(
            apiErr.description,
            "Bad Request: chat not found",
            "description phải lấy từ json.description"
          );
          assert.equal(apiErr.classification.type, "fatal", "chat not found ⇒ fatal");
          return true;
        }
      );
    });

    it("nhánh !json.ok với 5xx: statusCode phản ánh HTTP status, phân loại retryable", async () => {
      const client = makeClient(
        stubFetch(502, { ok: false, error_code: 502, description: "Bad Gateway" })
      );

      await assert.rejects(
        () => client.sendMessage({ chat_id: -100123, text: "hi" }),
        (err: unknown) => {
          const apiErr = err as TelegramApiError;
          assert.ok(apiErr instanceof TelegramApiError);
          assert.equal(apiErr.statusCode, 502);
          assert.equal(apiErr.telegramErrorCode, 502);
          assert.equal(apiErr.description, "Bad Gateway");
          assert.equal(apiErr.classification.type, "retryable");
          return true;
        }
      );
    });

    it("nhánh lỗi mạng: TelegramApiError vẫn mang description, không rỗng", async () => {
      const netErr = Object.assign(new Error("fetch failed"), { code: "ECONNRESET" });
      const client = makeClient(throwingFetch(netErr));

      await assert.rejects(
        () => client.sendMessage({ chat_id: -100123, text: "hi" }),
        (err: unknown) => {
          const apiErr = err as TelegramApiError;
          assert.ok(apiErr instanceof TelegramApiError);
          assert.equal(apiErr.classification.type, "retryable", "lỗi mạng phải retryable");
          assert.ok(
            typeof apiErr.description === "string" && apiErr.description.length > 0,
            `description phải có giá trị thật, nhận: ${String(apiErr.description)}`
          );
          assert.match(apiErr.description as string, /fetch failed/);
          return true;
        }
      );
    });

    it("429 vẫn ném TelegramRateLimitError kèm retry_after (không bị hai sửa trên làm hồi quy)", async () => {
      const client = makeClient(
        stubFetch(429, {
          ok: false,
          error_code: 429,
          description: "Too Many Requests",
          parameters: { retry_after: 7 },
        })
      );

      await assert.rejects(
        () => client.sendMessage({ chat_id: -100123, text: "hi" }),
        (err: unknown) => {
          assert.ok(err instanceof TelegramRateLimitError);
          assert.equal((err as TelegramRateLimitError).retryAfterSeconds, 7);
          return true;
        }
      );
    });
  });
});
