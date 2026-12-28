import { MailSendError, type MailMessage, type MailSender } from "./mail-sender.js";

export interface BrevoMailConfig {
  apiKey: string | undefined;
  from: string | undefined;
  fromName: string | undefined;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const API_URL = "https://api.brevo.com/v3/smtp/email";
const TIMEOUT_MS = 10_000;
export const DEFAULT_MAIL_FROM = "no-reply@hungnghiepcungai.com";
export const DEFAULT_MAIL_FROM_NAME = "Hưng Nghiệp Cùng AI";

function errorKindForStatus(status: number): MailSendError["kind"] {
  if (status === 401 || status === 403) return "auth";
  if (status === 402 || status === 429) return "quota";
  if (status >= 500) return "transient";
  return "rejected";
}

export class BrevoMailSender implements MailSender {
  constructor(
    private readonly config: BrevoMailConfig,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  async send(message: MailMessage): Promise<void> {
    if (!this.config.apiKey || !this.config.from) {
      throw new MailSendError("config_missing");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const result = await this.fetchFn(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "api-key": this.config.apiKey },
        body: JSON.stringify({
          sender: { email: this.config.from, name: this.config.fromName ?? DEFAULT_MAIL_FROM_NAME },
          to: [{ email: message.to }],
          subject: message.subject,
          htmlContent: message.html,
          textContent: message.text,
          ...(message.attachments && message.attachments.length > 0
            ? { attachment: message.attachments.map((file) => ({ name: file.name, content: file.contentBase64 })) }
            : {}),
        }),
        signal: controller.signal,
      });
      if (!result.ok) {
        throw new MailSendError(errorKindForStatus(result.status));
      }
    } catch (error) {
      if (error instanceof MailSendError) throw error;
      throw new MailSendError("transient");
    } finally {
      clearTimeout(timeout);
    }
  }
}
