import { NextRequest, NextResponse } from "next/server";
import { dispatch, makeLimiter, validateDispatch } from "@/lib/dispatch";
import { smsConfig } from "@/lib/sms";

export const dynamic = "force-dynamic";
const allowSms = makeLimiter();

// Tells the interface whether approving will send a real SMS or record a dry run.
export function GET() {
  const { provider, to } = smsConfig();
  return NextResponse.json({ provider, demoPhone: to ? `${to.slice(0, 4)}•••${to.slice(-3)}` : null });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const v = validateDispatch(body);
  if (typeof v === "string") return NextResponse.json({ error: v }, { status: 400 });
  const result = await dispatch(v, { allowSms });
  return NextResponse.json(result);
}
