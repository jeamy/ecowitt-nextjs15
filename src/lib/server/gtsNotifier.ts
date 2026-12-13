import { promises as fs } from "node:fs";
import path from "node:path";
import type { Transporter } from "nodemailer";
import { describeGts, formatGtsDate, localIsoDate, loadGrasslandTemperatureSum, type GtsResult } from "@/lib/gts";
import { gtsRecipientsFromEnv, mailConfigFromEnv, sendMail, type MailMessage } from "@/lib/server/mailer";

export const GTS_MAIL_SUBJECT = "Grünlandtemperatursumme für optimales Düngen erreicht";

interface GtsNotifyState {
  year: number;
  reachedDate: string;
  handledAt: string;
  sent: boolean;
  note?: string;
}

function statePath() {
  return process.env.GTS_NOTIFY_STATE_PATH || path.join(process.cwd(), "data", "gts-notify.json");
}

async function readState(): Promise<GtsNotifyState | null> {
  try {
    return JSON.parse(await fs.readFile(statePath(), "utf8")) as GtsNotifyState;
  } catch {
    return null;
  }
}

async function writeState(state: GtsNotifyState) {
  const file = statePath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(state, null, 2), "utf8");
}

export function buildGtsMail(to: string, result: GtsResult, options: { test?: boolean } = {}): MailMessage {
  const lines = [
    ...(options.test ? ["*** Testmail der Ecowitt-Wetterstation – der Versand funktioniert. ***", ""] : []),
    ...describeGts(result).map((line, index) => (index === 0 ? line.replace(/^(Ja|Nein)\. /, "") : line)),
    "",
    "Warum erst ab 200 °C düngen?",
    "• Nährstoffaufnahme: Darunter ruhen Gräser und Bodenmikroorganismen noch, Stickstoff wird nicht verarbeitet.",
    "• Schutz vor Auswaschung: Zu früh ausgebrachter Dünger wird ungenutzt ausgespült und belastet als Nitrat das Grundwasser.",
    "• Günstigster Zeitpunkt: Um die 200-Grad-Marke (im Hausgarten oft schon ab 150 °C) starten die Wurzeln und verwerten den Dünger am effizientesten.",
  ];
  return {
    to,
    subject: GTS_MAIL_SUBJECT,
    text: lines.join("\n"),
  };
}

export async function sendGtsTestMail(now = new Date(), transport?: Transporter) {
  const to = gtsRecipientsFromEnv();
  if (!to) throw new Error("GTS_ALERT_TO is not configured");
  const result = await loadGrasslandTemperatureSum(now.getFullYear(), localIsoDate(now));
  const info = await sendMail(buildGtsMail(to, result, { test: true }), transport);
  return { to, gts: result, ...info };
}

function daysSince(isoDay: string, now: Date) {
  const then = new Date(`${isoDay}T12:00:00`);
  return Math.floor((now.getTime() - then.getTime()) / 86_400_000);
}

/**
 * Sends the GTS mail once per year, when the threshold has just been crossed.
 * If the threshold was crossed longer ago than GTS_ALERT_MAX_AGE_DAYS (for
 * example right after the first deploy), the year is recorded as handled
 * without sending a stale alert.
 */
export async function checkGtsAndNotify(
  now = new Date(),
  options: { transport?: Transporter; load?: typeof loadGrasslandTemperatureSum } = {}
) {
  const { transport, load = loadGrasslandTemperatureSum } = options;
  const to = gtsRecipientsFromEnv();
  if (!to || !mailConfigFromEnv()) return { status: "not_configured" as const };
  const year = now.getFullYear();
  const state = await readState();
  if (state?.year === year) return { status: "already_handled" as const, state };

  const result = await load(year, localIsoDate(now));
  if (!result.reached || !result.reachedDate) return { status: "not_reached" as const, gts: result };

  const maxAgeDays = Math.max(0, Number(process.env.GTS_ALERT_MAX_AGE_DAYS || 7));
  const age = daysSince(result.reachedDate, now);
  if (age > maxAgeDays) {
    const skipped: GtsNotifyState = {
      year,
      reachedDate: result.reachedDate,
      handledAt: now.toISOString(),
      sent: false,
      note: `Schwelle bereits am ${formatGtsDate(result.reachedDate)} erreicht (vor ${age} Tagen); keine verspätete Mail gesendet.`,
    };
    await writeState(skipped);
    return { status: "stale_skipped" as const, state: skipped, gts: result };
  }

  await sendMail(buildGtsMail(to, result), transport);
  const sent: GtsNotifyState = { year, reachedDate: result.reachedDate, handledAt: now.toISOString(), sent: true };
  await writeState(sent);
  return { status: "sent" as const, state: sent, gts: result };
}
