import { Injectable, Logger } from '@nestjs/common';
import type { EmailMessage, EmailSenderPort } from './email-sender.port';

/**
 * Placeholder EmailSenderPort implementation: logs the message instead
 * of actually sending it. This is the same "build the readiness, not
 * the missing external integration" pattern already established for
 * ETA e-invoice credentials (see sales-einvoice-spike.md and
 * eta_credentials — config storage only, no real submission engine
 * until real credentials/a provider decision exist). Choosing a real
 * transactional-email provider (SES, SendGrid, Postmark, etc.) and
 * wiring real SMTP/API credentials is a deliberate, separate decision
 * for the user to make — not something to invent here. Swapping this
 * for a real sender later is a one-file change: implement
 * EmailSenderPort and rebind EMAIL_SENDER in EmailModule.
 */
@Injectable()
export class ConsoleEmailSender implements EmailSenderPort {
  private readonly logger = new Logger(ConsoleEmailSender.name);

  async send(message: EmailMessage): Promise<void> {
    // In production the body (a password-reset / invite link) never goes to the log: whoever reads the logs could
    // take over the account (security review 2026-12-09). Local dev keeps it, to follow the link.
    const body = process.env.NODE_ENV === 'production' ? '(body not logged in production: no email provider is set up yet)' : message.body;
    this.logger.warn(`[email:not-actually-sent] to=${message.to} subject="${message.subject}"\n${body}`);
  }
}
