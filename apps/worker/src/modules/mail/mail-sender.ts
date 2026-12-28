export type MailSendErrorKind = "quota" | "rejected" | "auth" | "transient" | "config_missing";

const STATUS_BY_KIND: Record<MailSendErrorKind, number> = {
  quota: 429,
  rejected: 400,
  auth: 401,
  transient: 503,
  // Thiếu cấu hình sửa được bằng deploy, nên đi đường thử lại như `transient`.
  config_missing: 503,
};

export class MailSendError extends Error {
  readonly status: number;

  constructor(readonly kind: MailSendErrorKind) {
    super(kind);
    this.name = "MailSendError";
    this.status = STATUS_BY_KIND[kind];
  }
}

export interface MailAttachment {
  name: string;
  /** Nội dung tệp mã hoá base64. */
  contentBase64: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: MailAttachment[];
}

export interface MailSender {
  send(message: MailMessage): Promise<void>;
}
