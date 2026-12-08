import nodemailer from 'nodemailer';
import type { MailSettings } from './config.ts';

export interface Mailer {
  sendOtp(email: string, code: string): Promise<void>;
  sendInvitation(email: string, eventId: string, token: string): Promise<void>;
}

export async function connectSmtp(config: MailSettings): Promise<Mailer> {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    requireTLS: config.port !== 465,
    auth: { user: config.user, pass: config.password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await transport.verify();
  } catch {
    throw new Error('SMTP connection, TLS or authentication failed');
  }

  async function send(email: string, subject: string, text: string) {
    await transport.sendMail({ from: config.from, to: { address: email, name: '' }, subject, text });
  }

  return {
    sendOtp: (email, code) => send(email, 'Your Portkey login code', `Your Portkey code is ${code}. It expires in 5 minutes.`),
    sendInvitation: (email, eventId, token) => send(email, 'Portkey event staff invitation',
      `You were invited to staff event ${eventId}. Sign in with this email address and enter this invitation token: ${token}\n\nIt expires in 24 hours.`),
  };
}
