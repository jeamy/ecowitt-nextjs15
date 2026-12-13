import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import nodemailer from "nodemailer";
import { computeGrasslandTemperatureSum, gtsMonthWeight } from "@/lib/gts";
import type { DailyAggregateRow } from "@/lib/statistics";
import { buildGtsMail, GTS_MAIL_SUBJECT } from "@/lib/server/gtsNotifier";
import { mailConfigFromEnv, sendMail } from "@/lib/server/mailer";
import {
  computeStatisticsChatFactsFromDailyRows,
  formatStatisticsChatAnswer,
  parseStatisticsQuestion,
} from "@/lib/statisticsChat";

function day(date: string, tavg: number | null): DailyAggregateRow {
  return { day: date, tmax: null, tmin: null, tavg, rain_day: null, wind_max: null, gust_max: null, wind_avg: null };
}

function yearRows(year: number, tavgFor: (month: number) => number | null, until = `${year}-12-31`) {
  const rows: DailyAggregateRow[] = [];
  for (let d = new Date(Date.UTC(year, 0, 1)); d.toISOString().slice(0, 10) <= until; d.setUTCDate(d.getUTCDate() + 1)) {
    rows.push(day(d.toISOString().slice(0, 10), tavgFor(d.getUTCMonth() + 1)));
  }
  return rows;
}

test("GTS weights January 0.5, February 0.75, March onward 1", () => {
  assert.equal(gtsMonthWeight(1), 0.5);
  assert.equal(gtsMonthWeight(2), 0.75);
  assert.equal(gtsMonthWeight(3), 1);
  assert.equal(gtsMonthWeight(12), 1);
});

test("GTS skips days at or below 0 °C and reports the crossing day", () => {
  const rows = [
    day("2026-01-01", 4),   // 2
    day("2026-01-02", -3),  // skipped, not subtracted
    day("2026-01-03", 0),   // skipped
    day("2026-02-01", 8),   // 6
    day("2026-03-01", 100), // 100 -> 108
    day("2026-03-02", 50),  // 158 -> garden mark
    day("2026-03-03", 42),  // 200 -> reached
    day("2026-03-04", 10),
  ];
  const gts = computeGrasslandTemperatureSum(rows, 2026, "2026-03-04");
  assert.equal(gts.sum, 210);
  assert.equal(gts.reached, true);
  assert.equal(gts.reachedDate, "2026-03-03");
  assert.equal(gts.gardenReachedDate, "2026-03-02");
  assert.equal(gts.daysCounted, 6);
  assert.equal(gts.validDays, 8);
  assert.equal(gts.expectedDays, 63);
  assert.equal(gts.missingDays, 55);
});

test("GTS ignores rows after the as-of date and of other years", () => {
  const rows = [day("2025-12-31", 50), day("2026-01-10", 10), day("2026-04-01", 500)];
  const gts = computeGrasslandTemperatureSum(rows, 2026, "2026-03-31");
  assert.equal(gts.sum, 5);
  assert.equal(gts.reached, false);
});

test("GTS question bypasses sensor and threshold parsing", () => {
  const now = new Date("2026-03-25T10:00:00");
  for (const question of [
    "Ist die Grünlandtemperatursumme schon erreicht?",
    "Wurde die Grünlandtemperatursumme von 200 °C erreicht?",
    "Kann ich schon düngen?",
    "Wie hoch ist die GTS?",
  ]) {
    const intent = parseStatisticsQuestion(question, now);
    assert.equal(intent.operation, "grassland_temperature_sum", question);
    assert.equal(intent.dataset, undefined, question);
    assert.deepEqual(intent.periods, [{ label: "2026 bis 2026-03-25", start: "2026-01-01", end: "2026-03-25" }]);
  }
  const past = parseStatisticsQuestion("Wann war die Grünlandtemperatursumme 2025 erreicht?", now);
  assert.deepEqual(past.periods, [{ label: "2025", start: "2025-01-01", end: "2025-12-31" }]);
});

test("GTS chat answer starts with Ja or Nein", () => {
  const rows = yearRows(2026, (month) => (month <= 2 ? 2 : 6), "2026-04-30");
  const reachedIntent = parseStatisticsQuestion("Ist die Grünlandtemperatursumme erreicht?", new Date("2026-04-30T12:00:00"));
  const reached = computeStatisticsChatFactsFromDailyRows(reachedIntent, rows);
  assert.equal(reached.gts?.reached, true);
  assert.deepEqual(reached.warnings, []);
  assert.match(formatStatisticsChatAnswer(reached), /^Ja\. Die Grünlandtemperatursumme 2026 hat 200 °C am \d{2}\.\d{2}\.2026 erreicht/);

  const earlyIntent = parseStatisticsQuestion("Kann ich schon düngen?", new Date("2026-02-10T12:00:00"));
  const early = computeStatisticsChatFactsFromDailyRows(earlyIntent, rows);
  assert.equal(early.gts?.reached, false);
  assert.match(formatStatisticsChatAnswer(early), /^Nein\. .*fehlen noch/);
});

test("GTS mail is rendered and sent through the configured transport", async () => {
  const rows = yearRows(2026, (month) => (month <= 2 ? 2 : 6), "2026-04-30");
  const gts = computeGrasslandTemperatureSum(rows, 2026, "2026-04-30");
  const mail = buildGtsMail("garden@example.com", gts, { test: true });
  assert.equal(mail.subject, GTS_MAIL_SUBJECT);
  assert.match(mail.text, /Testmail/);
  assert.match(mail.text, /^Die Grünlandtemperatursumme 2026 hat 200 °C/m);

  const config = mailConfigFromEnv({ SMTP_HOST: "smtp.example.com", SMTP_PORT: "465", MAIL_FROM: "station@example.com" } as unknown as NodeJS.ProcessEnv);
  assert.equal(config?.secure, true);
  assert.equal(mailConfigFromEnv({} as unknown as NodeJS.ProcessEnv), null);

  const transport = nodemailer.createTransport({ jsonTransport: true });
  const info = await sendMail(mail, transport, config);
  assert.deepEqual(info.envelope?.to, ["garden@example.com"]);
});

test("GTS report mail for a past year names the crossing date", () => {
  const rows = yearRows(2025, (month) => (month <= 2 ? 2 : 6));
  const gts = computeGrasslandTemperatureSum(rows, 2025);
  const mail = buildGtsMail("garden@example.com", gts, { report: true, now: new Date("2026-12-13T12:00:00") });
  assert.equal(mail.subject, `${GTS_MAIL_SUBJECT} – 2025 am ${gts.reachedDate!.slice(8, 10)}.${gts.reachedDate!.slice(5, 7)}.2025`);
  assert.match(mail.text, /^Auswertung 2025/);
  assert.match(mail.text, /Damit begann 2025 die nachhaltige Vegetationsperiode/);
  assert.doesNotMatch(mail.text, /Testmail/);
});

test("GTS notifier sends once per year and skips stale crossings", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gts-"));
  const saved = { ...process.env };
  try {
    Object.assign(process.env, {
      GTS_NOTIFY_STATE_PATH: path.join(dir, "state.json"),
      GTS_ALERT_TO: "garden@example.com",
      SMTP_HOST: "smtp.example.com",
      MAIL_FROM: "station@example.com",
    });
    const { checkGtsAndNotify } = await import("@/lib/server/gtsNotifier");
    const rows = yearRows(2026, (month) => (month <= 2 ? 2 : 6));
    const load = async (year: number, asOf?: string) => computeGrasslandTemperatureSum(rows, year, asOf);
    const sent: unknown[] = [];
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const origSend = transport.sendMail.bind(transport);
    (transport as any).sendMail = (mail: unknown) => { sent.push(mail); return origSend(mail as any); };

    const before = await checkGtsAndNotify(new Date("2026-02-01T12:00:00"), { transport, load });
    assert.equal(before.status, "not_reached");
    const crossing = computeGrasslandTemperatureSum(rows, 2026).reachedDate!;
    const onTime = await checkGtsAndNotify(new Date(`${crossing}T18:00:00`), { transport, load });
    assert.equal(onTime.status, "sent");
    assert.equal(sent.length, 1);
    const again = await checkGtsAndNotify(new Date(`${crossing}T23:00:00`), { transport, load });
    assert.equal(again.status, "already_handled");
    assert.equal(sent.length, 1);

    const stale = await checkGtsAndNotify(new Date("2027-12-13T12:00:00"), {
      transport,
      load: async (_year, asOf) => computeGrasslandTemperatureSum(yearRows(2027, () => 6), 2027, asOf),
    });
    assert.equal(stale.status, "stale_skipped");
    assert.equal(sent.length, 1);
    const state = JSON.parse(await readFile(path.join(dir, "state.json"), "utf8"));
    assert.equal(state.year, 2027);
    assert.equal(state.sent, false);
  } finally {
    process.env = saved;
    await rm(dir, { recursive: true, force: true });
  }
});
