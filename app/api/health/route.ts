import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";
export function GET() {
  return NextResponse.json({ ok: true, firmsKeySet: Boolean(process.env.FIRMS_MAP_KEY) });
}
