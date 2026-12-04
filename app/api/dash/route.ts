import { NextResponse } from "next/server";
import { DASH_KINDS, readDash, type DashKind } from "@/lib/reportDash";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Read-only report dashboards: ?kind=seo | meta4m | google
export function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const kind = q.get("kind") as DashKind;
  if (!DASH_KINDS.includes(kind)) return NextResponse.json({ error: "Unknown dashboard." }, { status: 400 });
  try {
    return NextResponse.json(readDash(kind, q.get("fresh") === "1"), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "This dashboard could not read its data files." }, { status: 500 });
  }
}
