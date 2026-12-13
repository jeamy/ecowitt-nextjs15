import { NextResponse } from "next/server";
import { requireAdminRequest } from "@/lib/server/adminAuth";
import { sendGtsTestMail } from "@/lib/server/gtsNotifier";

export const runtime = "nodejs";

/**
 * POST /api/notify/gts/test
 * Sends a test mail with the current Grünlandtemperatursumme to GTS_ALERT_TO.
 * With ?year=YYYY (an earlier year) it sends that year's report instead.
 * Requires the admin token (Authorization: Bearer … or x-admin-token).
 */
export async function POST(req: Request) {
  const unauthorized = requireAdminRequest(req);
  if (unauthorized) return unauthorized;
  try {
    const yearParam = new URL(req.url).searchParams.get("year");
    const result = await sendGtsTestMail(new Date(), undefined, yearParam ? Number(yearParam) : undefined);
    return NextResponse.json({ ok: true, ...result });
  } catch (e: any) {
    console.error("[gts] test mail failed:", e?.message || e);
    return NextResponse.json({ ok: false, error: String(e?.message || e) }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({ ok: false, error: "Method not allowed" }, { status: 405 });
}
