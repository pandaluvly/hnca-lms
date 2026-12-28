/**
 * Bộ đếm parse-fail cho webhook Zalo — nợ N8 (`.ai/DEBT-zalo-bot.md`),
 * plan đã duyệt: `.ai/PLAN-N8-canh-bao-parse-fail-zalo.md`.
 *
 * ĐAU THẬT ĐANG ĐÓNG: 2026-09-03 parser đọc sai hình dạng payload -> trả 400
 * -> Zalo KHÔNG retry (400 là lỗi client) -> mất 100% tin học viên TRONG IM
 * LẶNG, 2 tiếng mới tìm ra.
 *
 * VÌ SAO HAI ĐIỀU KIỆN CHỨ KHÔNG MỘT NGƯỠNG (Panda duyệt 2026-09-04):
 *   - Một tin lạ lẻ (ảnh/sticker/voice) parse-fail là VÔ HẠI, réo lên là nhiễu
 *     -> vài lần là người ta ngó lơ cả kênh cảnh báo.
 *   - MỌI tin parse-fail là mất sạch lưu lượng -> phải réo ngay.
 * Ngưỡng tỉ lệ đơn thuần KHÔNG giải được: tỉ lệ bắt buộc phải kèm số mẫu tối
 * thiểu (không thì 1 sticker = 100% fail = réo), nhưng lớp <50 học viên có thể
 * cả buổi không đủ số mẫu đó => Zalo đổi payload mà báo động chờ tới hôm sau.
 * Nên: C1 (fail LIÊN TIẾP) bắt ca lưu lượng thấp — chính là ca của dự án này —
 * và C2 (tỉ lệ trong cửa sổ) bắt ca lưu lượng cao có tin tốt xen kẽ khiến C1
 * không bao giờ đủ chuỗi. Réo khi MỘT TRONG HAI đúng (OR, không phải AND).
 *
 * KHÔNG có I/O trong file này — thuần tính toán, `now` tiêm được — để ngưỡng
 * test được mà không cần mạng, không cần đợi thời gian thật trôi.
 *
 * CHỐT (LATCH) — sửa sau review độc lập vòng 2 (codex/sol, 2026-09-05):
 * heartbeat chỉ ĐỌC trạng thái mỗi 60s. Nếu 3 fail rồi 1 tin tốt cùng rơi vào
 * khoảng giữa hai nhịp, C1 đã bị xoá trước khi ai kịp nhìn ⇒ **không bao giờ
 * réo**, đúng ca đang cần bắt (Zalo đổi payload nhưng thỉnh thoảng có tin lọt).
 * Nên: hễ ngưỡng CHẠM là chốt lại lý do ngay TẠI THỜI ĐIỂM ghi nhận; nhịp
 * heartbeat kế tiếp phải đẩy `down` ít nhất một lần rồi mới được xoá chốt.
 * Lấy mẫu thưa KHÔNG được phép nuốt sự kiện.
 *
 * ĐÃ BIẾT, KHÔNG GIẤU: bộ đếm nằm trong bộ nhớ tiến trình, restart là mất.
 * Chấp nhận được vì chỉ 1 replica, và mất đếm chỉ làm báo động CHẬM hơn, không
 * làm báo SAI.
 */

export interface ParseAlertConfig {
  /** C1 — số lần parse-fail liên tiếp đủ để réo. */
  consecutiveThreshold: number;
  /** C2 — độ rộng cửa sổ trượt (ms). */
  windowMs: number;
  /** C2 — số mẫu tối thiểu trong cửa sổ mới xét tỉ lệ (chặn "1 sticker = 100%"). */
  minSamples: number;
  /** C2 — tỉ lệ fail/tổng đủ để réo (0..1). */
  failRatio: number;
}

export const DEFAULT_PARSE_ALERT_CONFIG: ParseAlertConfig = {
  consecutiveThreshold: 3,
  windowMs: 15 * 60_000,
  minSamples: 10,
  failRatio: 0.5,
};

export interface ParseAlertSnapshot {
  alerting: boolean;
  consecutiveFailures: number;
  windowSamples: number;
  windowFailures: number;
  /** Cộng dồn từ lúc khởi động — dùng cho ca B (tin lạ lẻ tẻ): nhìn được, không réo. */
  totalFailures: number;
  totalSuccesses: number;
  reason?: string;
  /** Có giá trị khi trạng thái đỏ đến TỪ CHỐT — truyền lại vào `clearLatch()`. */
  latchId?: number;
}

interface Sample {
  at: number;
  ok: boolean;
}

export class ParseAlertTracker {
  private readonly config: ParseAlertConfig;
  private readonly now: () => number;
  private samples: Sample[] = [];
  private consecutiveFailures = 0;
  private totalFailures = 0;
  private totalSuccesses = 0;
  /** Chốt: ngưỡng đã chạm nhưng heartbeat CHƯA kịp đẩy `down` lần nào. */
  private latchedReason: string | undefined;
  /**
   * Số hiệu của chốt hiện tại, tăng mỗi lần chốt MỚI được đặt.
   *
   * Có nó vì `clearLatch()` xoá vô điều kiện là sai (review vòng 4 bắt): một
   * nhịp heartbeat đọc chốt #1, trong lúc đang push thì tin hỏng mới đặt chốt
   * #2, push xong xoá vô điều kiện là **nuốt mất chốt #2**. Nay chỉ xoá đúng
   * cái chốt mình đã nhìn thấy.
   */
  private latchId = 0;

  constructor(config: Partial<ParseAlertConfig> = {}, now: () => number = Date.now) {
    this.config = normalizeConfig(config);
    this.now = now;
  }

  recordSuccess(): void {
    this.totalSuccesses += 1;
    this.consecutiveFailures = 0;
    this.push(true);
  }

  recordFailure(): void {
    this.totalFailures += 1;
    this.consecutiveFailures += 1;
    this.push(false);
    // Đánh giá NGAY, không đợi heartbeat hỏi — xem ghi chú CHỐT ở đầu file.
    const live = this.evaluate(false);
    if (live.alerting) {
      this.latchedReason = live.reason;
      this.latchId += 1;
    }
  }

  /**
   * Có đang ở trạng thái phải réo không.
   *
   * HỒI PHỤC: một lần parse thành công xoá chuỗi C1 ngay, nhưng nếu C2 vẫn
   * vượt (cửa sổ còn nhiều fail) thì VẪN đỏ — đúng ý đồ: một tin lọt qua không
   * chứng minh dây đã nối lại. Chỉ hết đỏ khi CẢ HAI điều kiện tắt.
   */
  shouldAlert(): boolean {
    return this.evaluate().alerting;
  }

  /** Đọc thuần, KHÔNG xoá chốt — dùng cho `/health`. */
  snapshot(): ParseAlertSnapshot {
    return this.evaluate();
  }

  /**
   * Xoá chốt. CHỈ được gọi SAU KHI `pushKuma` đã trả về THÀNH CÔNG với
   * `status=down` — không phải lúc đọc.
   *
   * Bản trước gộp đọc-và-xoá làm một (`snapshotForPush`) và review độc lập
   * vòng 3 bắt đúng: nhịp `down` gặp lỗi mạng hoặc bị Cloudflare Access chặn
   * thì chốt ĐÃ mất, nhịp sau đẩy `up`, cảnh báo bị nuốt HOÀN TOÀN — đúng thứ
   * cái chốt sinh ra để chống. Đọc và xoá phải tách rời.
   */
  clearLatch(observedLatchId: number): void {
    if (this.latchedReason === undefined) return;
    // Chốt đã bị thay bằng cái mới trong lúc push ⇒ KHÔNG xoá. Nhịp sau sẽ đẩy nó.
    if (observedLatchId !== this.latchId) return;
    this.latchedReason = undefined;
  }

  private push(ok: boolean): void {
    this.samples.push({ at: this.now(), ok });
    this.prune();
  }

  private prune(): void {
    const cutoff = this.now() - this.config.windowMs;
    // Mẫu xếp theo thời gian tăng dần => cắt phần đầu là đủ, không cần lọc cả mảng.
    let firstKept = 0;
    while (firstKept < this.samples.length && this.samples[firstKept].at <= cutoff) {
      firstKept += 1;
    }
    if (firstKept > 0) {
      this.samples = this.samples.slice(firstKept);
    }
  }

  private evaluate(includeLatch = true): ParseAlertSnapshot {
    this.prune();
    const windowSamples = this.samples.length;
    const windowFailures = this.samples.reduce((n, s) => (s.ok ? n : n + 1), 0);

    // `latchId` đi kèm MỌI nhánh đỏ, không riêng nhánh chốt. Chỉ gắn vào nhánh
    // chốt là sai: khi đỏ do điều kiện SỐNG (C1 còn hiệu lực) thì heartbeat
    // không nhận được id nào để xoá ⇒ chốt sống mãi ⇒ kẹt đỏ vĩnh viễn kể cả
    // sau khi đã lành.
    const base = {
      consecutiveFailures: this.consecutiveFailures,
      windowSamples,
      windowFailures,
      totalFailures: this.totalFailures,
      totalSuccesses: this.totalSuccesses,
      ...(includeLatch && this.latchedReason !== undefined ? { latchId: this.latchId } : {}),
    };

    if (this.consecutiveFailures >= this.config.consecutiveThreshold) {
      return {
        ...base,
        alerting: true,
        reason:
          `${this.consecutiveFailures} lan parse-fail LIEN TIEP ` +
          `(nguong ${this.config.consecutiveThreshold})`,
      };
    }

    if (windowSamples >= this.config.minSamples) {
      const ratio = windowFailures / windowSamples;
      if (ratio >= this.config.failRatio) {
        return {
          ...base,
          alerting: true,
          reason:
            `${windowFailures}/${windowSamples} tin parse-fail trong ` +
            `${Math.round(this.config.windowMs / 60_000)} phut ` +
            `(${Math.round(ratio * 100)}% >= nguong ${Math.round(this.config.failRatio * 100)}%)`,
        };
      }
    }

    if (includeLatch && this.latchedReason !== undefined) {
      return {
        ...base,
        alerting: true,
        reason: `${this.latchedReason} (da hoi phuc sau do, nhung nguong DA cham giua hai nhip)`,
      };
    }

    return { ...base, alerting: false };
  }
}

/**
 * Env sai kiểu KHÔNG được lọt vào ngưỡng.
 *
 * Tiền lệ đã trả giá (review_diff 2026-08-22, `apps/bot/src/heartbeat.ts`):
 * `Number("60s")` ra NaN, `?? mặc-định` KHÔNG bắt được NaN (chỉ bắt null/undefined)
 * -> setInterval(NaN) chạy ~mỗi 1ms -> bão request. Ở đây NaN/0/âm làm ngưỡng vô
 * nghĩa (vd consecutiveThreshold=0 => réo ngay từ tin đầu). Nên: giá trị không
 * hợp lệ -> dùng mặc định + WARN, không im lặng tin đầu vào.
 */
function normalizeConfig(input: Partial<ParseAlertConfig>): ParseAlertConfig {
  const out = { ...DEFAULT_PARSE_ALERT_CONFIG };
  for (const key of Object.keys(DEFAULT_PARSE_ALERT_CONFIG) as (keyof ParseAlertConfig)[]) {
    const value = input[key];
    if (value === undefined) continue;
    const valid = Number.isFinite(value) && value > 0 && (key !== "failRatio" || value <= 1);
    if (valid) {
      out[key] = value;
    } else {
      console.warn(
        `[parse-alert] ${key} khong hop le (${String(value)}) — dung mac dinh ${out[key]}`,
      );
    }
  }
  return out;
}

/** Đọc số từ env, trả undefined nếu vắng — việc validate do normalizeConfig lo. */
export function readParseAlertConfigFromEnv(env: NodeJS.ProcessEnv): Partial<ParseAlertConfig> {
  const num = (raw: string | undefined): number | undefined =>
    raw === undefined || raw.trim() === "" ? undefined : Number(raw);
  return {
    consecutiveThreshold: num(env.PARSE_ALERT_CONSECUTIVE),
    windowMs: num(env.PARSE_ALERT_WINDOW_MS),
    minSamples: num(env.PARSE_ALERT_MIN_SAMPLES),
    failRatio: num(env.PARSE_ALERT_RATIO),
  };
}
