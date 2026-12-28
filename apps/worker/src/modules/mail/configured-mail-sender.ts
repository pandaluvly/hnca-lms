import { BrevoMailSender, type BrevoMailConfig } from "./brevo-mail-sender.js";
import type { MailSender } from "./mail-sender.js";

export function createConfiguredMailSender(config: BrevoMailConfig): MailSender {
  return new BrevoMailSender(config);
}
