import nodemailer, { type Transporter } from "nodemailer";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface MailConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

/** SMTP settings from the environment, or null when mail is not configured. */
export function mailConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MailConfig | null {
  const host = env.SMTP_HOST?.trim();
  const from = (env.MAIL_FROM || env.SMTP_USER || "").trim();
  if (!host || !from) return null;
  const port = Number(env.SMTP_PORT || 587);
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465;
  return {
    host,
    port: Number.isFinite(port) && port > 0 ? port : 587,
    secure,
    user: env.SMTP_USER?.trim() || undefined,
    pass: env.SMTP_PASS || undefined,
    from,
  };
}

export function createMailTransport(config: MailConfig): Transporter {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.user ? { user: config.user, pass: config.pass } : undefined,
  });
}

/** Comma-separated recipients of the GTS notification. */
export function gtsRecipientsFromEnv(env: NodeJS.ProcessEnv = process.env) {
  return (env.GTS_ALERT_TO || "").split(",").map((item) => item.trim()).filter(Boolean).join(", ");
}

export async function sendMail(message: MailMessage, transport?: Transporter, config = mailConfigFromEnv()) {
  if (!config) throw new Error("MAIL_NOT_CONFIGURED: set SMTP_HOST and MAIL_FROM");
  const transporter = transport || createMailTransport(config);
  const info = await transporter.sendMail({ from: config.from, ...message });
  return {
    messageId: info.messageId as string | undefined,
    accepted: (info.accepted || []) as unknown[],
    envelope: info.envelope as { from?: string | false; to?: string[] } | undefined,
  };
}
