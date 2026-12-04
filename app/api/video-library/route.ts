import { NextResponse } from "next/server";
import { LibraryError, getJob, idForPath, latestJob, listInbox, listLibrary, startEdit, type EditJob } from "@/lib/videoLibrary";
import { isPlainObject } from "@/lib/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** a finished job carries the library ids of its outputs, so the screen can play them at once */
function withIds(job: EditJob | null) {
  if (!job?.result?.formats) return job;
  const ids = Object.fromEntries(Object.entries(job.result.formats).map(([k, p]) => [k, idForPath(p)]));
  return { ...job, video_ids: ids };
}

function failure(error: unknown) {
  const status = error instanceof LibraryError ? error.status : 500;
  return NextResponse.json({ error: error instanceof LibraryError ? error.message : "Edited Videos could not complete this request." }, { status });
}

export function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams;
    const job = q.get("job");
    if (job) return NextResponse.json({ job: withIds(getJob(job)), inbox: listInbox() }, { headers: { "Cache-Control": "no-store" } });
    return NextResponse.json(
      { ...listLibrary(q.get("fresh") === "1"), job: withIds(latestJob()), inbox: listInbox() },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return failure(error);
  }
}

export async function POST(req: Request) {
  let raw: unknown;
  try { raw = await req.json(); } catch { return NextResponse.json({ error: "Expected a JSON request." }, { status: 400 }); }
  if (!isPlainObject(raw) || raw.action !== "edit" || typeof raw.inbox !== "string") {
    return NextResponse.json({ error: "Expected { action: 'edit', inbox }." }, { status: 400 });
  }
  try {
    return NextResponse.json({ job: startEdit({
      inbox: raw.inbox,
      post: raw.post === true,
      title: typeof raw.title === "string" ? raw.title : undefined,
      theme: typeof raw.theme === "string" ? raw.theme : undefined,
      frame: raw.frame === "fit" ? "fit" : undefined,
      music: raw.music === "none" ? "none" : undefined,
    }) }, { status: 202 });
  } catch (error) {
    return failure(error);
  }
}
