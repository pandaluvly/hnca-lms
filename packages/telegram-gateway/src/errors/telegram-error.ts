// Các lớp lỗi Telegram Gateway (SPEC-cross-core-bot §7.4-7.5, §8.4)
import type { ErrorClassification } from "../types.js";

export class TelegramGatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelegramGatewayError";
  }
}

export class TelegramApiError extends TelegramGatewayError {
  readonly statusCode?: number;
  readonly telegramErrorCode?: number;
  readonly description?: string;
  readonly classification: ErrorClassification;

  constructor(message: string, classification: ErrorClassification, extra?: { statusCode?: number; telegramErrorCode?: number; description?: string }) {
    super(message);
    this.name = "TelegramApiError";
    this.classification = classification;
    this.statusCode = extra?.statusCode;
    this.telegramErrorCode = extra?.telegramErrorCode;
    this.description = extra?.description;
  }
}

export class TelegramRateLimitError extends TelegramGatewayError {
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = "TelegramRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class TelegramSecurityError extends TelegramGatewayError {
  readonly forbiddenPermission: string;

  constructor(forbiddenPermission: string, message?: string) {
    super(message || `Quyền bị cấm tuyệt đối theo SPEC-cross-core-bot §8.4: ${forbiddenPermission}`);
    this.name = "TelegramSecurityError";
    this.forbiddenPermission = forbiddenPermission;
  }
}
