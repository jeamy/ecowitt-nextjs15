import type { DailyAggregateRow } from "@/lib/statistics";

/**
 * Grünlandtemperatursumme (GTS).
 *
 * From January 1, every positive daily mean temperature (above 0 °C) is added
 * up, weighted by month: January × 0.5, February × 0.75, from March on × 1.0.
 * Days with a mean at or below 0 °C are skipped, not subtracted. When the sum
 * reaches 200 °C the sustained growing season begins: grass and soil take up
 * fertilizer from then on (in home gardens often already from 150 °C).
 *
 * Days without a valid daily mean are not filled in; they lower the sum and
 * are reported as missing days.
 */

export const GTS_THRESHOLD = 200;
export const GTS_GARDEN_THRESHOLD = 150;

export interface GtsResult {
  year: number;
  /** Last calendar day included (YYYY-MM-DD). */
  asOf: string;
  sum: number;
  threshold: number;
  reached: boolean;
  reachedDate: string | null;
  gardenThreshold: number;
  gardenReachedDate: string | null;
  daysCounted: number;
  validDays: number;
  expectedDays: number;
  missingDays: number;
  lastDataDay: string | null;
}

export function gtsMonthWeight(month: number) {
  if (month === 1) return 0.5;
  if (month === 2) return 0.75;
  return 1;
}

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

export function localIsoDate(date: Date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function daysBetweenInclusive(start: string, end: string) {
  const a = Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)) - 1, Number(start.slice(8, 10)));
  const b = Date.UTC(Number(end.slice(0, 4)), Number(end.slice(5, 7)) - 1, Number(end.slice(8, 10)));
  return Math.max(0, Math.round((b - a) / 86_400_000) + 1);
}

function round1(value: number) {
  return Math.round(value * 10) / 10;
}

/**
 * Computes the GTS of `year` up to and including `asOf` (YYYY-MM-DD; defaults
 * to Dec 31 of that year). Rows outside that range are ignored.
 */
export function computeGrasslandTemperatureSum(
  rows: DailyAggregateRow[],
  year: number,
  asOf = `${year}-12-31`,
  threshold = GTS_THRESHOLD
): GtsResult {
  const start = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const end = asOf < yearEnd ? asOf : yearEnd;
  const inRange = rows
    .filter((row) => row.day >= start && row.day <= end)
    .sort((a, b) => a.day.localeCompare(b.day));

  let sum = 0;
  let reachedDate: string | null = null;
  let gardenReachedDate: string | null = null;
  let daysCounted = 0;
  let validDays = 0;
  let lastDataDay: string | null = null;
  const seen = new Set<string>();

  for (const row of inRange) {
    if (seen.has(row.day)) continue;
    seen.add(row.day);
    const tavg = typeof row.tavg === "number" && Number.isFinite(row.tavg) ? row.tavg : null;
    if (tavg === null) continue;
    validDays += 1;
    lastDataDay = row.day;
    if (tavg <= 0) continue;
    daysCounted += 1;
    sum += tavg * gtsMonthWeight(Number(row.day.slice(5, 7)));
    if (!gardenReachedDate && sum >= GTS_GARDEN_THRESHOLD) gardenReachedDate = row.day;
    if (!reachedDate && sum >= threshold) reachedDate = row.day;
  }

  const expectedDays = end >= start ? daysBetweenInclusive(start, end) : 0;
  return {
    year,
    asOf: end,
    sum: round1(sum),
    threshold,
    reached: reachedDate !== null,
    reachedDate,
    gardenThreshold: GTS_GARDEN_THRESHOLD,
    gardenReachedDate,
    daysCounted,
    validDays,
    expectedDays,
    missingDays: Math.max(0, expectedDays - validDays),
    lastDataDay,
  };
}

/** Loads the daily rows of `year` up to `asOf` and computes its GTS. */
export async function loadGrasslandTemperatureSum(year: number, asOf?: string): Promise<GtsResult> {
  const { ensureMainParquetsInRange } = await import("@/lib/db/ingest");
  const { queryDailyAggregatesInRange } = await import("@/lib/statistics");
  const end = asOf || `${year}-12-31`;
  const startDate = new Date(`${year}-01-01T00:00:00`);
  const endDate = new Date(`${end}T23:59:59`);
  const parquets = await ensureMainParquetsInRange(startDate, endDate);
  const rows = parquets.length ? await queryDailyAggregatesInRange(parquets, startDate, endDate) : [];
  return computeGrasslandTemperatureSum(rows, year, end);
}

export function formatGtsNumber(value: number) {
  return value.toLocaleString("de-DE", { maximumFractionDigits: 1 });
}

export function formatGtsDate(iso: string) {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

/** German plain-text summary, shared by chat answers and notification mails. */
export function describeGts(result: GtsResult, now = new Date()) {
  const past = result.year < now.getFullYear();
  const sumText = `${formatGtsNumber(result.sum)} °C`;
  const lines: string[] = [];
  if (result.reached && result.reachedDate) {
    lines.push(`Ja. Die Grünlandtemperatursumme ${result.year} hat ${result.threshold} °C am ${formatGtsDate(result.reachedDate)} erreicht; Stand ${formatGtsDate(result.asOf)}: ${sumText}.`);
    lines.push(past
      ? `Damit begann ${result.year} die nachhaltige Vegetationsperiode – ab diesem Tag konnten Gräser und Boden Dünger optimal aufnehmen.`
      : "Damit hat die nachhaltige Vegetationsperiode begonnen – Gräser und Boden nehmen Dünger jetzt optimal auf.");
  } else {
    const remaining = Math.max(0, result.threshold - result.sum);
    lines.push(`Nein. Die Grünlandtemperatursumme ${result.year} liegt am ${formatGtsDate(result.asOf)} bei ${sumText}; bis ${result.threshold} °C fehlen noch ${formatGtsNumber(remaining)} °C.`);
    if (result.gardenReachedDate) {
      lines.push(`Die Hausgarten-Marke von ${result.gardenThreshold} °C wurde am ${formatGtsDate(result.gardenReachedDate)} erreicht – im Hausgarten kann schon gedüngt werden.`);
    } else {
      lines.push("Mit dem Düngen noch warten: Gräser und Bodenmikroorganismen ruhen noch, früh ausgebrachter Stickstoff würde ausgewaschen.");
    }
  }
  if (result.reached && result.gardenReachedDate && result.gardenReachedDate !== result.reachedDate) {
    lines.push(`Die Hausgarten-Marke von ${result.gardenThreshold} °C war am ${formatGtsDate(result.gardenReachedDate)} erreicht.`);
  }
  lines.push("Berechnung: Summe aller positiven Tagesmitteltemperaturen seit 1. Jänner, Jänner × 0,5, Februar × 0,75, ab März × 1.");
  if (result.missingDays > 0) {
    lines.push(`Hinweis: Für ${result.missingDays} von ${result.expectedDays} Tagen fehlen Tagesmittel; die Summe kann dadurch zu niedrig sein.`);
  }
  return lines;
}
