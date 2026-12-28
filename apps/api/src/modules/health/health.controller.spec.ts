import { ServiceUnavailableException } from "@nestjs/common";
import { HTTP_CODE_METADATA } from "@nestjs/common/constants";
import type { PrismaService } from "../../common/database/prisma.service";
import type { ApiSchemaGuard } from "./api-schema-guard";
import { HealthController } from "./health.controller";

/** Schema đủ cột — các ca dưới đây không đo chốt schema (xem `api-schema-guard.integration.spec.ts`). */
function guardOk(): ApiSchemaGuard {
  return { check: () => Promise.resolve({ ok: true, missing: [] }) } as unknown as ApiSchemaGuard;
}

/**
 * Ngưỡng `stuck` — phải khớp `OUTBOX_STUCK_AFTER_MS` trong `health.controller.ts`.
 * Cố ý KHÔNG import hằng đó: nếu test dùng chung một hằng với code, đổi hằng ở
 * một chỗ sẽ đổi cả hai phía và phép kiểm mất răng. Ghi lại độc lập ở đây để
 * lệch ngưỡng bị bắt.
 */
const NGUONG_STUCK_MS = 5 * 60 * 1000;

/** Mốc thời gian đóng băng cho mọi test trong file — xem `beforeEach`. */
const DONG_HO_CO_DINH = new Date("2026-09-07T00:00:00.000Z");

interface OutboxCounts {
  dead_letter: number;
  stuck: number;
}

/**
 * `outbox()` gọi `count()` HAI lần với `where` khác nhau. Mock KHÔNG phân biệt
 * bằng thứ tự gọi (hai câu chạy trong `Promise.all`, bám thứ tự là bám vào chi
 * tiết cài đặt), mà **khớp CHÍNH XÁC hình dạng `where`**.
 *
 * Vì sao khắt khe tới mức này: bản đầu chỉ kiểm `where.status === "dead_letter"`
 * rồi coi MỌI câu còn lại là câu đếm `stuck` — nghĩa là bộ lọc
 * `pending`/`processing` hay điều kiện `next_attempt_at` bị sai, bị thiếu, hay
 * bị đổi thành thứ khác thì test VẪN XANH. Review độc lập 2026-09-06 bắt.
 * Nay `where` lạ ⇒ REJECT to tiếng, không lặng lẽ trả một con số.
 */
function makePrisma(
  queryRaw: () => Promise<unknown>,
  outbox: OutboxCounts | Error = { dead_letter: 0, stuck: 0 },
): PrismaService {
  const count = (args: {
    where: Record<string, unknown>;
  }): Promise<number> => {
    if (outbox instanceof Error) return Promise.reject(outbox);
    const where = args.where;
    const keys = Object.keys(where).sort();

    if (keys.join(",") === "status" && where.status === "dead_letter") {
      return Promise.resolve(outbox.dead_letter);
    }

    const status = where.status as { in?: unknown } | undefined;
    const nextAttemptAt = where.nextAttemptAt as { lt?: unknown } | undefined;
    // Khoá cả key LỒNG BÊN TRONG, không chỉ key tầng ngoài: review vòng 3
    // (2026-09-06) chỉ ra `status:{in:[...], not:"processing"}` hoặc
    // `nextAttemptAt:{lt, gt}` vẫn lọt nếu chỉ đếm key tầng ngoài — mà đó
    // chính là những biến dạng làm sai truy vấn thật.
    const chiCoKey = (o: unknown, key: string): boolean =>
      typeof o === "object" &&
      o !== null &&
      Object.keys(o).length === 1 &&
      Object.keys(o)[0] === key;

    // `lt` phải là mốc "now - 5 phút" CHÍNH XÁC, không chỉ "là một Date".
    //
    // Vòng 4 review (job 5a771e2a0171): `instanceof Date` một mình vẫn nhận hai
    // truy vấn SAI HẲN — mốc TƯƠNG LAI (`Date.now()+300_000`, đếm cả event chưa
    // tới hạn là `stuck` ⇒ monitor đỏ giả) và `new Date(NaN)` (so sánh luôn
    // false ⇒ `stuck` luôn 0, XANH GIẢ đúng lúc worker chết — chiều nguy hiểm hơn).
    //
    // Vòng 5 (job 44df7c13532a): bản vá dùng dung sai ±5s VẪN chưa đóng — một
    // cutoff lệch 4s so với `OUTBOX_STUCK_AFTER_MS` vẫn lọt, mà nới dung sai thì
    // lỗ rộng thêm, siết thì đỏ giả khi CI bị preempt. Dung sai là hướng sai.
    // Cách đúng: ĐÓNG BĂNG đồng hồ (fake timers, xem `beforeEach`) rồi so BẰNG
    // NHAU tuyệt đối — không còn cửa sổ nào để lọt, và cũng không còn phụ thuộc
    // tốc độ máy nên không thể đỏ giả.
    const lt = nextAttemptAt?.lt;
    const ltDungNguong =
      lt instanceof Date && lt.getTime() === Date.now() - NGUONG_STUCK_MS;

    const laCauStuck =
      keys.join(",") === "nextAttemptAt,status" &&
      chiCoKey(status, "in") &&
      Array.isArray(status?.in) &&
      status.in.length === 2 &&
      status.in.includes("pending") &&
      status.in.includes("processing") &&
      chiCoKey(nextAttemptAt, "lt") &&
      ltDungNguong;
    if (laCauStuck) return Promise.resolve(outbox.stuck);

    return Promise.reject(
      new Error(
        `count() nhận where ngoài hợp đồng: ${JSON.stringify(where)}. ` +
          `Chỉ chấp nhận {status:"dead_letter"} hoặc ` +
          `{status:{in:["pending","processing"]}, nextAttemptAt:{lt:<Date>}} ` +
          `với <Date> ĐÚNG BẰNG mốc "now - ${NGUONG_STUCK_MS}ms" = ` +
          `${new Date(Date.now() - NGUONG_STUCK_MS).toISOString()} ` +
          `(đồng hồ đã đóng băng nên so bằng nhau tuyệt đối); lệch dù chỉ 1ms, ` +
          `mốc tương lai, hay Date không hợp lệ — đều BỊ TỪ CHỐI.`,
      ),
    );
  };
  return {
    $queryRaw: queryRaw,
    outboxEvent: { count },
  } as unknown as PrismaService;
}

describe("HealthController", () => {
  // Đóng băng ĐỒNG HỒ để mock so mốc
  // `nextAttemptAt.lt` BẰNG NHAU tuyệt đối thay vì bằng dung sai. Review vòng 5
  // (job 44df7c13532a) chỉ ra dung sai vừa để lọt truy vấn sai (lệch 4s) vừa có
  // thể đỏ giả khi CI bị preempt — đóng băng loại bỏ cả hai cùng lúc.
  //
  // Thứ duy nhất bị giả là `Date` — xem danh sách `doNotFake` bên dưới. Hai vòng
  // review liên tiếp bắt bản trước liệt kê THIẾU (vòng 6: `clearImmediate`,
  // `hrtime`; vòng 7: 4 API animation/idle). Bài học: allowlist kiểu "kê những
  // cái nghĩ là cần" luôn thiếu — kê TRỌN BỘ rồi trừ đúng cái muốn giả.
  beforeEach(() => {
    jest.useFakeTimers({
      // TRỌN BỘ `FakeableAPI` của Jest 29, TRỪ đúng `Date`. Liệt kê hết thay vì
      // "những cái nghĩ là cần" để câu "chỉ `Date` bị giả" đúng theo định nghĩa,
      // không phải đúng theo may mắn. Review vòng 6 bắt thiếu `clearImmediate`
      // + `hrtime`; vòng 7 (job e744e9ae25fc) bắt thiếu nốt 4 API animation/idle.
      doNotFake: [
        "cancelAnimationFrame",
        "cancelIdleCallback",
        "clearImmediate",
        "clearInterval",
        "clearTimeout",
        "hrtime",
        "nextTick",
        "performance",
        "queueMicrotask",
        "requestAnimationFrame",
        "requestIdleCallback",
        "setImmediate",
        "setInterval",
        "setTimeout",
      ],
    });
    jest.setSystemTime(DONG_HO_CO_DINH);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("live() -> luôn 200, không chạm dependency nào", () => {
    const controller = new HealthController(
      makePrisma(() => Promise.resolve([{ "?column?": 1 }])),
      guardOk(),
    );
    expect(controller.live()).toEqual({ status: "ok" });
  });

  it("ready() -> DB connect được thì trả ok/db:true", async () => {
    const controller = new HealthController(
      makePrisma(() => Promise.resolve([{ "?column?": 1 }])),
      guardOk(),
    );
    await expect(controller.ready()).resolves.toEqual({
      status: "ok",
      db: true,
    });
  });

  it("GET /health/ready vẫn 200 khi agy được cấu hình tới shim không thể kết nối", async () => {
    const savedAgyEnv = {
      baseUrl: process.env.ASSISTANT_GEMINI_BASE_URL,
      key: process.env.ASSISTANT_GEMINI_KEY,
      model: process.env.ASSISTANT_GEMINI_MODEL,
    };
    process.env.ASSISTANT_GEMINI_BASE_URL = "http://127.0.0.1:1/v1";
    process.env.ASSISTANT_GEMINI_KEY = "unreachable-shim-key";
    process.env.ASSISTANT_GEMINI_MODEL = "unreachable-shim-model";

    try {
      const controller = new HealthController(
        makePrisma(() => Promise.resolve([{ "?column?": 1 }])),
        guardOk(),
      );
      await expect(controller.ready()).resolves.toEqual({ status: "ok", db: true });
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, HealthController.prototype.ready)).toBeUndefined();
    } finally {
      if (savedAgyEnv.baseUrl === undefined) delete process.env.ASSISTANT_GEMINI_BASE_URL;
      else process.env.ASSISTANT_GEMINI_BASE_URL = savedAgyEnv.baseUrl;
      if (savedAgyEnv.key === undefined) delete process.env.ASSISTANT_GEMINI_KEY;
      else process.env.ASSISTANT_GEMINI_KEY = savedAgyEnv.key;
      if (savedAgyEnv.model === undefined) delete process.env.ASSISTANT_GEMINI_MODEL;
      else process.env.ASSISTANT_GEMINI_MODEL = savedAgyEnv.model;
    }
  });

  // RULES §V9: DB fail thì trả 503, không trả 200. Literal ID `CHAOS-DB-01`
  // theo `docs/spec/10. SPEC-testing.md §3` (Test ID Literal Convention) — đây là bản UNIT (mock `$queryRaw`
  // reject), bổ sung bởi `db/chaos-db-01-verify.mjs` chạy trong CI (`api`
  // job, §11) là bản INFRA THẬT (cắt Postgres service container thật) —
  // 2 lớp khác nhau, không thay thế nhau.
  it("CHAOS-DB-01 (unit): ready() -> DB fail phải NÉM ServiceUnavailableException (503), không trả 200 kèm db:false", async () => {
    const controller = new HealthController(
      makePrisma(() => Promise.reject(new Error("connect ETIMEDOUT"))),
      guardOk(),
    );
    await expect(controller.ready()).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(controller.ready()).rejects.toMatchObject({
      status: 503,
    });
  });

  /**
   * §V9 — thêm 2026-09-06 sau khi nghiệm thu 7 lệnh khởi sinh trên PROD phát
   * ra 3 domain event đầu tiên và CẢ BA chết `dead_letter` mà không ai được
   * báo. Xem docstring `outbox()` cho lý do thiết kế.
   */
  it("outbox() -> sạch cả hai phía thì outbox_healthy:true (keyword Kuma khớp)", async () => {
    const controller = new HealthController(
      makePrisma(() => Promise.resolve([{ "?column?": 1 }]), {
        dead_letter: 0,
        stuck: 0,
      }),
      guardOk(),
    );
    await expect(controller.outbox()).resolves.toEqual({
      status: "ok",
      outbox_healthy: true,
    });
  });

  it("outbox() -> CÓ dead_letter (worker chạy nhưng bỏ cuộc) -> outbox_healthy:false, vẫn HTTP 200", async () => {
    const controller = new HealthController(
      makePrisma(() => Promise.resolve([{ "?column?": 1 }]), {
        dead_letter: 3,
        stuck: 0,
      }),
      guardOk(),
    );
    await expect(controller.outbox()).resolves.toEqual({
      status: "ok",
      outbox_healthy: false,
    });
  });

  it("outbox() -> CÓ stuck (worker CHẾT, không row nào vào dead_letter) -> outbox_healthy:false", async () => {
    // Đây là ca mà bản đầu của endpoint MÙ hoàn toàn: chỉ đếm `dead_letter`
    // thì worker chết -> row kẹt `pending` -> monitor xanh trong khi đường
    // phát event đã đứng hẳn. Review độc lập 2026-09-06 bắt.
    const controller = new HealthController(
      makePrisma(() => Promise.resolve([{ "?column?": 1 }]), {
        dead_letter: 0,
        stuck: 7,
      }),
      guardOk(),
    );
    await expect(controller.outbox()).resolves.toEqual({
      status: "ok",
      outbox_healthy: false,
    });
  });

  it("outbox() -> DB fail phải NÉM 503, KHÔNG được trả 0", async () => {
    // Ca nguy hiểm nhất: trả 0 khi không đo được sẽ làm monitor XANH trong lúc
    // thực tế không biết gì — đúng loại "xanh giả" mà §V9 muốn diệt.
    const controller = new HealthController(
      makePrisma(
        () => Promise.resolve([{ "?column?": 1 }]),
        new Error("connect ETIMEDOUT"),
      ),
      guardOk(),
    );
    await expect(controller.outbox()).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(controller.outbox()).rejects.toMatchObject({ status: 503 });
  });

  /**
   * Khoá HTTP 200 Ở TẦNG METADATA, không phải bằng cách gọi method.
   *
   * Review độc lập 2026-09-06 chỉ ra: mọi test trên đây gọi thẳng
   * `controller.outbox()`, nên ai đó thêm `@HttpCode(503)` vào route thì toàn
   * bộ vẫn XANH — trong khi hành vi HTTP thật đã đổi và Coolify/monitor
   * status-only sẽ hiểu nhầm thành "app chết". Cùng lối với
   * `curriculum.routes.metadata.spec.ts`: đọc metadata rẻ hơn dựng e2e, và
   * thứ cần khẳng định đúng là "decorator có/không nằm đó".
   */
  it("outbox() KHÔNG có @HttpCode override -> giữ mặc định 200 của Nest cho GET", () => {
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, HealthController.prototype.outbox),
    ).toBeUndefined();
  });
});
