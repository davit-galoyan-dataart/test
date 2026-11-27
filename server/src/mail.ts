import nodemailer from 'nodemailer';
import { config } from './config.js';

const transport = config.smtpUrl ? nodemailer.createTransport(config.smtpUrl) : null;

export async function sendMail(to: string, subject: string, text: string): Promise<void> {
  if (!transport) {
    console.log(`[mail] SMTP not configured. To: ${to}\nSubject: ${subject}\n${text}`);
    return;
  }
  try {
    await transport.sendMail({ from: config.mailFrom, to, subject, text });
  } catch (e) {
    console.error('[mail] failed to send, message follows:', e);
    console.log(`To: ${to}\nSubject: ${subject}\n${text}`);
  }
}
