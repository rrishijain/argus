import { NextResponse } from "next/server";
import { StudioError, latestBatch, readBatch, startGenerate, startPublish } from "@/lib/adStudio";
import { isPlainObject } from "@/lib/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function failure(error: unknown) {
  const status = error instanceof StudioError ? error.status : 500;
  return NextResponse.json({ error: error instanceof StudioError ? error.message : "Ad Studio could not complete this request." }, { status });
}

export function GET(req: Request) {
  try {
    const id = new URL(req.url).searchParams.get("id");
    return NextResponse.json({ batch: id ? readBatch(id) : latestBatch() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(req: Request) {
  let raw: unknown;
  try { raw = await req.json(); } catch { return NextResponse.json({ error: "Expected a JSON request." }, { status: 400 }); }
  if (!isPlainObject(raw)) return NextResponse.json({ error: "Expected an action." }, { status: 400 });
  try {
    if (raw.action === "generate") {
      return NextResponse.json({ batch: startGenerate({
        count: typeof raw.count === "number" ? raw.count : undefined,
        topic: typeof raw.topic === "string" ? raw.topic : undefined,
      }) }, { status: 202 });
    }
    if ((raw.action === "publish" || raw.action === "plan") && typeof raw.id === "string") {
      // a live push must be confirmed by the client, every time
      if (raw.action === "publish" && raw.confirm !== "PAUSED") return NextResponse.json({ error: "Confirmation missing." }, { status: 400 });
      return NextResponse.json({ batch: startPublish(raw.id, raw.action === "plan") }, { status: 202 });
    }
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return failure(error);
  }
}
