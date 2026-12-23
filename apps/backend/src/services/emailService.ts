import net from 'node:net';
import tls from 'node:tls';
import type { AppConfig } from '../config/env.js';
import { logger } from '../utils/logger.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailDelivery {
  readonly isConfigured: boolean;
  sendEmail(message: EmailMessage): Promise<void>;
  sendPasswordResetOtpEmail(toEmail: string, otpCode: string, expiryMinutes: number): Promise<void>;
  sendPasswordChangedNotificationEmail(toEmail: string): Promise<void>;
}

/**
 * Lightweight outbound transactional email service using configured Resend API or SMTP server.
 * Fails closed when no external mail provider is configured and never logs OTPs or credentials.
 */
export class EmailService implements EmailDelivery {
  constructor(private readonly config: AppConfig) {}

  get isConfigured(): boolean {
    if (this.config.resendApiKey) return true;
    return Boolean(this.config.smtpHost && this.config.smtpFrom);
  }

  async sendEmail(message: EmailMessage): Promise<void> {
    if (!this.isConfigured) {
      throw new Error('Email delivery service is not configured.');
    }

    if (this.config.resendApiKey) {
      const from = this.config.smtpFrom || 'ELIX WALLET <no-reply@elixwallet.local>';
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
        }),
        signal: AbortSignal.timeout(Math.min(this.config.apiTimeoutMs || 10000, 10000)),
      });
      if (!res.ok) {
        logger.warn('Resend email delivery failed', { status: res.status });
        throw new Error(`Email provider responded with HTTP ${res.status}`);
      }
      return;
    }

    await this.sendViaSmtp(message);
  }

  async sendPasswordResetOtpEmail(
    toEmail: string,
    otpCode: string,
    expiryMinutes: number
  ): Promise<void> {
    await this.sendEmail({
      to: toEmail,
      subject: 'ELIX WALLET — Password Reset Verification Code',
      text: [
        'We received a request to reset your ELIX WALLET account login password.',
        '',
        `Your verification code is: ${otpCode}`,
        `This code expires in ${expiryMinutes} minutes.`,
        '',
        'Important: Resetting your ELIX account login password does not change or recover your locally encrypted device wallet PIN or seed phrase.',
        'If you did not request this change, you can safely ignore this message.',
      ].join('\n'),
    });
  }

  async sendPasswordChangedNotificationEmail(toEmail: string): Promise<void> {
    await this.sendEmail({
      to: toEmail,
      subject: 'ELIX WALLET — Your Account Password Was Changed',
      text: [
        'Your ELIX WALLET account login password has been updated.',
        '',
        'All previously active sessions have been revoked.',
        'Your non-custodial device wallet keys and encryption PIN remain unchanged.',
        '',
        'If you did not authorize this change, contact support immediately.',
      ].join('\n'),
    });
  }

  private async sendViaSmtp(message: EmailMessage): Promise<void> {
    const host = this.config.smtpHost;
    const port = this.config.smtpPort || 587;
    const from = this.config.smtpFrom;
    const user = this.config.smtpUser;
    const pass = this.config.smtpPass;
    const secure = this.config.smtpSecure || port === 465;

    await new Promise<void>((resolve, reject) => {
      let socket: net.Socket | tls.TLSSocket = secure
        ? tls.connect({ host, port, servername: host })
        : net.connect({ host, port });

      let buffer = '';
      let stage = 0;
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        if (err) reject(err);
        else resolve();
      };

      const timeout = setTimeout(() => {
        finish(new Error('SMTP connection timed out'));
      }, 10_000);

      const sendLine = (line: string) => {
        socket.write(`${line}\r\n`);
      };

      const handleResponse = (code: number, fullLine: string) => {
        if (code >= 400) {
          clearTimeout(timeout);
          finish(new Error(`SMTP error (${code}): ${fullLine.slice(0, 120)}`));
          return;
        }
        if (stage === 0) {
          stage = 1;
          sendLine(`EHLO elix-wallet.local`);
        } else if (stage === 1) {
          if (!secure && fullLine.includes('STARTTLS')) {
            stage = 2;
            sendLine('STARTTLS');
          } else if (user && pass) {
            stage = 3;
            const authToken = Buffer.from(`\u0000${user}\u0000${pass}`, 'utf8').toString('base64');
            sendLine(`AUTH PLAIN ${authToken}`);
          } else {
            stage = 4;
            sendLine(`MAIL FROM:<${from}>`);
          }
        } else if (stage === 2) {
          const upgraded = tls.connect({ socket, host, servername: host }, () => {
            socket = upgraded;
            attachListeners();
            stage = 25;
            sendLine('EHLO elix-wallet.local');
          });
        } else if (stage === 25) {
          if (user && pass) {
            stage = 3;
            const authToken = Buffer.from(`\u0000${user}\u0000${pass}`, 'utf8').toString('base64');
            sendLine(`AUTH PLAIN ${authToken}`);
          } else {
            stage = 4;
            sendLine(`MAIL FROM:<${from}>`);
          }
        } else if (stage === 3) {
          stage = 4;
          sendLine(`MAIL FROM:<${from}>`);
        } else if (stage === 4) {
          stage = 5;
          sendLine(`RCPT TO:<${message.to}>`);
        } else if (stage === 5) {
          stage = 6;
          sendLine('DATA');
        } else if (stage === 6) {
          stage = 7;
          const sanitizedSubject = message.subject.replace(/[\r\n]+/g, ' ');
          const body = [
            `From: ${from}`,
            `To: ${message.to}`,
            `Subject: ${sanitizedSubject}`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            '',
            message.text.replace(/^\./gm, '..'),
            '.',
          ].join('\r\n');
          sendLine(body);
        } else if (stage === 7) {
          stage = 8;
          sendLine('QUIT');
          clearTimeout(timeout);
          finish();
        }
      };

      const onData = (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let idx: number;
        while ((idx = buffer.indexOf('\r\n')) !== -1) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (!line) continue;
          const m = /^(\d{3})([ -])(.*)$/.exec(line);
          if (!m) continue;
          const code = Number(m[1]);
          const sep = m[2];
          if (sep === '-') {
            continue;
          }
          handleResponse(code, line);
        }
      };

      const onError = (err: Error) => {
        clearTimeout(timeout);
        finish(err);
      };

      const attachListeners = () => {
        socket.removeAllListeners('data');
        socket.removeAllListeners('error');
        socket.on('data', onData);
        socket.on('error', onError);
      };

      attachListeners();
    });
  }
}
