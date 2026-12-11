import nodemailer from 'nodemailer';
import type { MailSettings } from './config.ts';

export type OtpPurpose = 'login' | 'student_eligibility';

export interface Mailer {
  sendOtp(email: string, code: string, purpose?: OtpPurpose): Promise<void>;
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
    sendOtp: (email, code, purpose = 'login') => {
      if (purpose === 'student_eligibility') {
        return send(email, 'Your Portkey student eligibility code',
          `Your Portkey student eligibility code is ${code}. It expires in 5 minutes. Only use it for a request you initiated.`);
      }
      return send(email, 'Your Portkey login code', `Your Portkey code is ${code}. It expires in 5 minutes.`);
    },
    sendInvitation: (email, eventId, token) => send(email, 'Portkey event staff invitation',
      `You were invited to staff event ${eventId}. Sign in with this email address and enter this invitation token: ${token}\n\nIt expires in 24 hours.`),
  };
}
