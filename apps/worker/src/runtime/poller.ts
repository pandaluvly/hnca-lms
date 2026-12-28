// Poller<T> generic — Claim Protocol chuẩn §4. Engine THUẦN, không chứa SQL cụ
// thể của bảng nào (outbox/payment/telegram/...) — SQL cụ thể là tham số
// `PollerConfig<T>` truyền vào từ module Phase 1+ (§2.2: "generic, không phải
// suggested").
//
// v2 (`.ai/PLAN-worker-poller-v2.md`, PASS review độc lập 5 vòng): thêm nhánh
// `hasExternalEffect: true` — side effect gọi mạng ngoài (n8n/Telegram/R2...)
// PHẢI tách khỏi transaction (§4.3 rule 3 + §7.2), khác nhánh gốc Phase 0
// (`hasExternalEffect: false`, side effect DB thuần, KHÔNG đổi hành vi).
// `retryPolicy` tĩnh cũ đổi thành `retryPolicyFor(item)` — mở đường cho retry
// khác nhau theo `event_type` (cross-core §4.2), áp dụng cả 2 nhánh.
//
// LƯU Ý (follow-up Phase 0, ĐÃ MỞ ĐƯỜNG kỹ thuật ở v2): schema guard §3.2
// kiểm tồn tại cột `outbox_events.max_attempts` (giá trị lưu ở DB), trong khi
// engine dùng `retryPolicyFor(item).maxAttempts`. `retryPolicyFor` cho phép
// module trả về giá trị khác nhau theo item — quyết định DÙNG hay không dùng
// cột DB / cross-core §4.2 per-event vẫn để lại cho module (Phase 1a), không
// phải việc của engine.

import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { RetryPolicy } from "../config/constants.js";
import { MAX_ADAPTIVE_BACKOFF_MS } from "../config/constants.js";
import { withTransaction } from "../db/tx.js";
import type { DeadLetterMetadata } from "./retry.js";
import { buildDeadLetterMetadata, classifyError, computeNextAttempt } from "./retry.js";

export interface ClaimedItem {
  id: number | string;
  attempts: number;
  // Claim SQL §4.1 luôn RETURNING o.correlation_id — engine giữ lại field này
  // để buildDeadLetterMetadata() và mọi log entry (§12.3) có nguồn lấy, không
  // tự bịa.
  correlation_id: string | null;
}

export interface SettleFailureOutcome {
  attempts: number;
  nextAttemptAt: Date | null; // null khi deadLetter=true
  deadLetter: boolean;
  metadata: DeadLetterMetadata | null; // null khi chưa dead-letter
}

interface PollerConfigBase<T extends ClaimedItem> {
  consumerName: string;
  pollIntervalMs: number;
  batchSize: number;
  leaseTtlSec: number;

  /**
   * ĐỔI (v2) từ `retryPolicy: RetryPolicy` (Phase 0, giá trị tĩnh) sang hàm
   * theo item. Lý do: cross-core §4.2 gán retry khác nhau theo event_type
   * (vd 9/18 event n8n-eligible = "3 lần" thay vì 5 theo
   * RETRY_MATRIX.outbox_dispatch) — quyết định DÙNG hay không dùng khác biệt
   * này là của module dùng engine, engine chỉ cần không còn cứng hoá "1 giá
   * trị cho cả poller". Module không cần per-item override chỉ việc trả về
   * hằng số cố định (`() => RETRY_MATRIX.outbox_dispatch`).
   */
  retryPolicyFor(item: T): RetryPolicy;

  /** TX1 (claim, §4.1) — SKIP LOCKED, trả về batch đã gắn lease_token. */
  claim(client: PoolClient, batchSize: number, leaseToken: string, leaseTtlSec: number): Promise<T[]>;

  /**
   * §3.3 bước 4 graceful shutdown — nhả lease, KHÔNG tăng attempts. Dùng
   * chung cả 2 nhánh.
   *
   * ĐỔI (v2): thêm tham số `leaseToken` thứ 3 — BẮT BUỘC (không optional).
   * Lý do: nhánh `hasExternalEffect:true` có thể gọi hook này cho 1 item mà
   * `recordEffectResult` (TX-B) VỪA throw lỗi hạ tầng (xem `processExternalEffect`
   * bên dưới) — an toàn CHỈ KHI implementation tự fence
   * `WHERE lease_token=$leaseToken` (y hệt kỷ luật `recordEffectResult`,
   * dựa trên quy ước đã có sẵn xuyên suốt hệ thống: mọi UPDATE đổi status đều
   * tự clear `lease_token` cùng câu lệnh — nên 1 lệnh release "trễ"/"thừa"
   * luôn an toàn nhờ fence, không ghi đè nhầm 1 kết quả đã ghi thành công).
   * Bắt buộc bằng type để compiler chặn, không dựa vào kỷ luật comment —
   * đúng triết lý đã áp dụng cho `onLoopError` bên dưới.
   */
  releaseLease(item: T, client: PoolClient, leaseToken: string): Promise<void>;

  /**
   * BẮT BUỘC (không optional) — gọi khi `loop()` gặp lỗi hạ tầng và tự dừng
   * êm (§ghi chú trong `loop()`). Cố tình KHÔNG optional: nếu để optional,
   * module rất dễ "quên" wire tín hiệu này và poller chết lặng lẽ mà
   * `/readyz` vẫn 200, không log, không metric — đúng bẫy đã trả giá thật ở
   * RULES §V9 / CLAUDE.md ("hnca-api chạy nhiều ngày, log sạch, trạng thái
   * Running, mà hostname DB không resolve — connect lazy nên không ném
   * exception"). Bắt buộc bằng type để compiler chặn, không dựa vào kỷ luật
   * comment. Phase 0 chưa có poller thật nào chạy nên chưa có implementation
   * thật — chữ ký bắt buộc này CHỈ để đảm bảo module dùng engine không thể
   * lờ đi.
   */
  onLoopError(err: Error): void;
}

/**
 * Nhánh Phase 0 gốc — side effect THUẦN DB, không gọi mạng ngoài. Hành vi
 * `processInTransaction()` y hệt `processOne()` cũ của Phase 0, không đổi.
 */
export interface InTransactionPollerConfig<T extends ClaimedItem> extends PollerConfigBase<T> {
  hasExternalEffect: false;

  /** TX2 bước (a) — dedupe INSERT theo (consumer_name, event_id). false = đã xử lý trước đó (rowCount=0). */
  dedupe(item: T, tx: PoolClient): Promise<boolean>;
  /** Nhánh dedupe=false: chỉ settle, KHÔNG chạy execute. */
  settlePublished(item: T, tx: PoolClient): Promise<void>;

  /** TX2 bước (b) — fence check. false = lease đã bị reclaim, phải ROLLBACK không ghi gì. */
  assertFence(item: T, tx: PoolClient, leaseToken: string): Promise<boolean>;

  /**
   * TX2 bước (c) — side effect + business write. `ctx.leaseToken` truyền vào
   * để handler tự gọi `renewLease()` (lease.ts) nếu dự kiến chạy dài (§4.4) —
   * engine KHÔNG tự động renew hộ, vì chỉ handler biết mình có chạy dài hay không.
   */
  execute(item: T, tx: PoolClient, ctx: { leaseToken: string }): Promise<void>;

  /** TX2 bước (d) nhánh thành công. */
  settleSuccess(item: T, tx: PoolClient): Promise<void>;
  /** TX2 bước (d) nhánh thất bại — retry tiếp hoặc dead-letter, engine đã tính sẵn outcome. */
  settleFailure(item: T, tx: PoolClient, outcome: SettleFailureOutcome): Promise<void>;

  // Chặn trộn nhánh (review v1 blocker 4): union excess-property check chỉ
  // chặn khi member kia KHÔNG có field cùng tên — khai `never` ép lỗi build
  // thật nếu module gán nhầm hook của nhánh kia.
  performExternalEffect?: never;
  recordEffectResult?: never;
}

/**
 * Nhánh MỚI (v2) — side effect gọi mạng ngoài (n8n/Telegram/R2...), đúng tinh
 * thần §4.3 rule 3 + §7.2: KHÔNG giữ transaction lúc gọi external.
 *
 * KỶ LUẬT BẮT BUỘC (không enforce được bằng type, đọc kỹ trước khi implement
 * `recordEffectResult`): ledger dedupe (`consumer_processed_events` hoặc
 * tương đương) CHỈ ĐƯỢC GHI ở nhánh `result.ok === true`, CÙNG transaction
 * với settle 'published'. TUYỆT ĐỐI KHÔNG ghi ledger trước khi biết effect
 * thành công (vd trong 1 bước "TX-A" riêng trước khi gọi effect) — làm vậy
 * sẽ khiến 1 lần effect fail rồi retry bị coi là "đã xong" ở lần claim sau
 * (ledger tồn tại nhưng effect chưa từng chạy thành công), event bị đánh dấu
 * published giả, mất tin nhắn/side-effect thật (phát hiện ở review kế hoạch
 * vòng 1, `.ai/PLAN-worker-poller-v2.md` §0).
 */
export interface ExternalEffectPollerConfig<T extends ClaimedItem> extends PollerConfigBase<T> {
  // (Phase 2, `.ai/PLAN-worker-phase2.md` §0.1 — CHỈ ghi chú, không đổi logic
  // engine): kỷ luật "dedupe CHỈ ghi ở nhánh ok=true, CÙNG transaction với
  // settle 'published'" ở JSDoc phía trên áp dụng cho CONSUMER ĐƠN của 1
  // `ExternalEffectPollerConfig`. Nếu module tự dispatch NHIỀU handler bên
  // trong `performExternalEffect` (xem `apps/worker/src/modules/outbox/`),
  // MỖI handler tự chịu trách nhiệm nguyên tắc này cho dedupe CỦA RIÊNG NÓ:
  // side effect THUẦN DB (không gọi mạng ngoài, vd `notification_fanout`)
  // được phép INSERT ledger TRƯỚC trong CÙNG transaction với business write
  // (giống `execute()` của `InTransactionPollerConfig`); side effect GỌI
  // MẠNG NGOÀI (vd `n8n_dispatcher`) vẫn PHẢI ghi ledger SAU KHI effect thành
  // công, KHÔNG BAO GIỜ trước — nguyên tắc gốc không đổi cho loại side effect
  // này.
  hasExternalEffect: true;

  /**
   * Chạy NGOÀI MỌI TRANSACTION — không giữ connection, không giữ lock. Đây là
   * lúc duy nhất gọi HTTP ra ngoài. `ctx.leaseToken` cho module tự renew lease
   * nếu dự kiến chạy dài (§4.4). Muốn tối ưu "bỏ sớm nếu đã rõ ràng mất lease"
   * trước khi gọi effect (không bắt buộc, không phải correctness boundary —
   * an toàn thật sự nằm ở fence của `recordEffectResult`/`releaseLease`) thì
   * module tự mở connection riêng để gọi `assertLeaseHeld()` (`lease.ts`, cần
   * 1 `PoolClient` — hook này KHÔNG được engine cấp sẵn client, vì đang cố
   * tình chạy ngoài transaction).
   */
  performExternalEffect(item: T, ctx: { leaseToken: string }): Promise<void>;

  /**
   * TX-B — transaction RIÊNG, chạy SAU KHI `performExternalEffect` đã
   * resolve/reject. BẮT BUỘC:
   * - Chỉ INSERT ledger dedupe Ở NHÁNH `result.ok === true`, CÙNG transaction
   *   với settle 'published' (xem kỷ luật ở JSDoc interface phía trên).
   * - Tự fence lại bằng `WHERE lease_token=$leaseToken` trên MỌI UPDATE ghi
   *   kết quả (đúng pattern `lease.ts`: rowCount=0 = mất lease). rowCount=0
   *   ở đây nghĩa là effect đã xảy ra thật nhưng KHÔNG ghi được kết quả —
   *   PHẢI log warning có `correlation_id`/`event_id` (không được nuốt lặng
   *   lẽ) — không throw (không có gì để rollback).
   */
  recordEffectResult(
    item: T,
    tx: PoolClient,
    leaseToken: string,
    result: { ok: true } | { ok: false; outcome: SettleFailureOutcome },
  ): Promise<void>;

  dedupe?: never;
  settlePublished?: never;
  assertFence?: never;
  execute?: never;
  settleSuccess?: never;
  settleFailure?: never;
}

export type PollerConfig<T extends ClaimedItem> = InTransactionPollerConfig<T> | ExternalEffectPollerConfig<T>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Adaptive backoff thuần — §2.3: batch rỗng -> tăng dần (nhân đôi) tới trần
 * `MAX_ADAPTIVE_BACKOFF_MS`; batch có việc -> reset ngay về interval gốc.
 * Tách thành hàm thuần để test độc lập, không cần dựng cả vòng lặp Poller.
 */
export function computeNextPollDelay(currentDelayMs: number, batchWasEmpty: boolean, baseIntervalMs: number): number {
  if (!batchWasEmpty) {
    return baseIntervalMs;
  }
  const doubled = Math.max(baseIntervalMs, currentDelayMs) * 2;
  return Math.min(MAX_ADAPTIVE_BACKOFF_MS, doubled);
}

/** Đánh dấu nội bộ: fence check thất bại -> ROLLBACK, KHÔNG rethrow tiếp ra ngoài batch loop. */
class FenceLostSignal extends Error {}

export class Poller<T extends ClaimedItem> {
  private stopRequested = false;
  private loopPromise: Promise<void> | null = null;
  private currentDelayMs: number;
  private inflightBatch: T[] = [];
  private settledIds = new Set<T["id"]>();

  // v2 — item đang ở giữa `performExternalEffect`/TX-B (đã bắt đầu gọi effect,
  // CHƯA kết thúc cả TX-B ghi kết quả). `releaseUnfinishedLeases()` PHẢI bỏ
  // qua các item này — nhả lease giữa chừng sẽ làm TX-B chắc chắn mất fence
  // khi nó chạy tới, vứt bỏ kết quả effect ĐÃ XẢY RA THẬT.
  private effectInFlightIds = new Set<T["id"]>();

  // v2 — leaseToken của batch đang xử lý, set ngay khi `loop()` sinh token
  // cho batch đó (trước khi claim). `releaseUnfinishedLeases()` dùng field
  // này để gọi `config.releaseLease(item, client, leaseToken)` — bắt buộc
  // type-level thay vì để module tự mò từ `item`.
  private currentLeaseToken = "";

  constructor(
    private readonly pool: Pool,
    private readonly config: PollerConfig<T>,
    private readonly sleepFn: (ms: number) => Promise<void> = sleep,
  ) {
    this.currentDelayMs = config.pollIntervalMs;
  }

  start(): void {
    if (this.loopPromise) return; // đã start, không start chồng
    this.stopRequested = false;
    this.loopPromise = this.loop();
  }

  /** §3.3 bước 2 — dừng nhận batch MỚI. KHÔNG hủy batch đang chạy. */
  stopAcceptingNewBatches(): void {
    this.stopRequested = true;
  }

  /** Chờ vòng lặp hiện tại (nếu có) kết thúc hẳn — dùng trong graceful shutdown, đua với grace timer ở shutdown.ts. */
  async waitUntilIdle(): Promise<void> {
    if (this.loopPromise) {
      await this.loopPromise;
    }
  }

  /**
   * §3.3 bước 4 — gọi SAU khi hết `SHUTDOWN_GRACE_MS`: nhả lease của item
   * trong batch hiện tại CHƯA settle (chưa published/success/failure).
   * `attempts` KHÔNG đổi — đây là shutdown chủ động, không phải failure
   * nghiệp vụ (tinh thần INV-LEASE-01, §10.3).
   */
  async releaseUnfinishedLeases(): Promise<void> {
    const client = await this.pool.connect();
    try {
      for (const item of this.inflightBatch) {
        if (this.settledIds.has(item.id)) continue;
        // v2 — effect có thể vẫn đang bay (hoặc TX-B đang ghi kết quả) — bỏ
        // qua, để TX-B tự fence khi nó tới (có thể vẫn thành công nếu effect
        // xong kịp trước khi pool đóng — xem giới hạn còn lại đã ghi nhận ở
        // `.ai/PLAN-worker-poller-v2.md` §3).
        if (this.effectInFlightIds.has(item.id)) continue;
        await this.config.releaseLease(item, client, this.currentLeaseToken);
      }
    } finally {
      client.release();
    }
  }

  /** Lỗi hạ tầng cuối cùng khiến loop tự dừng (nếu có) — xem catch trong `loop()`. */
  private _lastError: Error | undefined;

  get lastError(): Error | undefined {
    return this._lastError;
  }

  private async loop(): Promise<void> {
    while (!this.stopRequested) {
      try {
        const leaseToken = randomUUID();
        this.currentLeaseToken = leaseToken;
        const batch = await withTransaction(this.pool, (client) =>
          this.config.claim(client, this.config.batchSize, leaseToken, this.config.leaseTtlSec),
        );
        this.inflightBatch = batch;
        this.settledIds = new Set();

        for (const item of batch) {
          await this.processOne(item, leaseToken);
          this.settledIds.add(item.id);
        }

        this.currentDelayMs = computeNextPollDelay(this.currentDelayMs, batch.length === 0, this.config.pollIntervalMs);

        if (this.stopRequested) break;
        await this.sleepFn(this.currentDelayMs);
      } catch (err) {
        // Lỗi hạ tầng thật (DB mất kết nối giữa transaction, v.v.) — KHÔNG để
        // promise của `loop()` reject ra ngoài: nếu không ai `await` kịp
        // `waitUntilIdle()` lúc lỗi xảy ra (bình thường, vì loop chạy nền),
        // Node coi đây là unhandled rejection và mặc định GIẾT CẢ PROCESS —
        // đúng thứ DB chỉ lỗi thoáng qua không nên gây ra (tinh thần Forbidden
        // #18: hạ tầng chậm/lỗi tạm thời ≠ worker chết). Dừng loop, lưu lỗi lại
        // để chẩn đoán; Phase 0 chưa nối logger có cấu trúc vào Poller (không
        // consumer thật nào chạy) — Phase 1 khi wire logger.ts PHẢI log có cấu
        // trúc ở đây, và cân nhắc cơ chế tự-restart có kiểm soát thay vì để
        // loop dừng hẳn lặng lẽ. (Phát hiện ở review code thật, không phải
        // review plan.)
        this._lastError = err instanceof Error ? err : new Error(String(err));
        try {
          // Bọc riêng: nếu bản thân onLoopError() throw (bug ở Phase 1+),
          // KHÔNG để nó thoát ra ngoài catch này — vẫn phải `break` êm, không
          // tạo lại đúng vấn đề unhandled-rejection mà fix này đang giải quyết.
          this.config.onLoopError(this._lastError);
        } catch {
          // Nuốt lỗi từ onLoopError() — xem comment ngay trên.
        }
        break;
      }
    }
  }

  private async processOne(item: T, leaseToken: string): Promise<void> {
    if (this.config.hasExternalEffect) {
      await this.processExternalEffect(item, leaseToken, this.config);
    } else {
      await this.processInTransaction(item, leaseToken, this.config);
    }
  }

  /** Y HỆT `processOne` của Phase 0 — chỉ đổi `retryPolicy` tĩnh -> `retryPolicyFor(item)`. */
  private async processInTransaction(item: T, leaseToken: string, config: InTransactionPollerConfig<T>): Promise<void> {
    try {
      await withTransaction(this.pool, async (tx) => {
        const isNew = await config.dedupe(item, tx);
        if (!isNew) {
          // Đã xử lý ở lần chạy trước (crash sau side effect, trước khi
          // settle) -> KHÔNG chạy lại side effect, chỉ settle. §4.2 (a).
          await config.settlePublished(item, tx);
          return;
        }

        const fenceOk = await config.assertFence(item, tx, leaseToken);
        if (!fenceOk) {
          throw new FenceLostSignal();
        }

        try {
          await config.execute(item, tx, { leaseToken });
          await config.settleSuccess(item, tx);
        } catch (err) {
          const policy = config.retryPolicyFor(item);
          const errorClass = classifyError(err);
          const nextAttempts = item.attempts + 1;
          const isDeadLetter = errorClass === "terminal" || nextAttempts >= policy.maxAttempts;

          await config.settleFailure(item, tx, {
            attempts: nextAttempts,
            nextAttemptAt: isDeadLetter ? null : computeNextAttempt(policy, nextAttempts),
            deadLetter: isDeadLetter,
            // `item.attempts` CHƯA tăng — dead-letter metadata phải khớp với
            // `outcome.attempts` (đã +1) ở trên, không phải giá trị attempts
            // cũ, nếu không `dead_letter_metadata.attempts` sẽ lệch 1 so với
            // cột `attempts` thật trong DB (phát hiện ở review code thật).
            metadata: isDeadLetter
              ? buildDeadLetterMetadata(err, { attempts: nextAttempts, correlation_id: item.correlation_id }, config.consumerName)
              : null,
          });
          // KHÔNG rethrow: dead-letter/retry-scheduled đều là kết quả nghiệp
          // vụ hợp lệ đã ghi nhận đầy đủ — transaction PHẢI COMMIT, không
          // phải lỗi hạ tầng cần ROLLBACK.
        }
      });
    } catch (err) {
      if (err instanceof FenceLostSignal) {
        // §4.2 (b): "ROLLBACK; Đã bị reclaim. Bỏ, KHÔNG ghi gì cả." —
        // withTransaction đã ROLLBACK khi bắt được throw này. Không rethrow
        // tiếp, coi như item đã xử lý xong (bỏ qua), next item.
        return;
      }
      // Lỗi hạ tầng thật (DB mất kết nối giữa transaction, v.v.) — không
      // phải lỗi nghiệp vụ của riêng item này. Phase 0 chưa nối logger có
      // cấu trúc vào đây (không có consumer thật chạy) — để bubble lên loop,
      // Phase 1 khi wire logger.ts cần bọc lại thay vì crash cả tiến trình.
      throw err;
    }
  }

  /**
   * v2 — nhánh external-effect. KHÔNG có `FenceLostSignal`/ROLLBACK-im-lặng ở
   * đây: fence-lost ở TX-B là trách nhiệm của `recordEffectResult` tự phát
   * hiện qua `rowCount=0` và tự quyết không throw (xem hợp đồng interface).
   */
  private async processExternalEffect(item: T, leaseToken: string, config: ExternalEffectPollerConfig<T>): Promise<void> {
    // `finally` bọc quanh CẢ `performExternalEffect` LẪN TX-B
    // (`recordEffectResult`) — không xoá sớm giữa 2 bước. Xoá sớm sẽ khiến
    // `releaseUnfinishedLeases()` có thể nhả lease ĐÚNG lúc effect vừa xong
    // nhưng TX-B chưa kịp COMMIT, vứt bỏ kết quả effect đã xảy ra thật.
    this.effectInFlightIds.add(item.id);
    try {
      let result: { ok: true } | { ok: false; outcome: SettleFailureOutcome };
      try {
        await config.performExternalEffect(item, { leaseToken });
        result = { ok: true };
      } catch (err) {
        const policy = config.retryPolicyFor(item);
        const errorClass = classifyError(err);
        const nextAttempts = item.attempts + 1;
        const isDeadLetter = errorClass === "terminal" || nextAttempts >= policy.maxAttempts;
        result = {
          ok: false,
          outcome: {
            attempts: nextAttempts,
            nextAttemptAt: isDeadLetter ? null : computeNextAttempt(policy, nextAttempts),
            deadLetter: isDeadLetter,
            metadata: isDeadLetter
              ? buildDeadLetterMetadata(err, { attempts: nextAttempts, correlation_id: item.correlation_id }, config.consumerName)
              : null,
          },
        };
      }

      // TX-B — lỗi hạ tầng ở ĐÂY (không kết nối được DB để ghi kết quả)
      // bubble lên loop() y hệt nhánh cũ. Không có gì để "bỏ qua" — effect đã
      // xảy ra rồi. Nếu `releaseUnfinishedLeases()` gọi `releaseLease` cho
      // item này sau đó (item không còn ở `effectInFlightIds` lẫn
      // `settledIds` vì `processOne` throw), điều đó AN TOÀN nhờ fence bên
      // trong `releaseLease` (xem hợp đồng ở `PollerConfigBase.releaseLease`).
      await withTransaction(this.pool, (tx) => config.recordEffectResult(item, tx, leaseToken, result));
    } finally {
      this.effectInFlightIds.delete(item.id);
    }
  }
}
