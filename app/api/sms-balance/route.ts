import { NextRequest, NextResponse } from "next/server";
import { getBalance } from "@/lib/sms";

export const dynamic = "force-dynamic";

// Admin-only: the eBulkSMS balance URL contains credentials, so it is only ever called from the
// server, and this endpoint requires the ADMIN_TOKEN header. Disabled when ADMIN_TOKEN is not set.
export async function GET(req: NextRequest) {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (req.headers.get("x-admin-token") !== token) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = await getBalance();
  return b.ok ? NextResponse.json({ success: true, units: b.units }) : NextResponse.json({ success: false, error: b.error }, { status: 502 });
}
