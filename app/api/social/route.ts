import { NextResponse } from "next/server";
import { readSocial } from "@/lib/socialCommand";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Read-only: the Social Command screen never posts or schedules anything.
export function GET(req: Request) {
  try {
    const fresh = new URL(req.url).searchParams.get("fresh") === "1";
    return NextResponse.json(readSocial(fresh), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Social Command could not read the social files." }, { status: 500 });
  }
}
