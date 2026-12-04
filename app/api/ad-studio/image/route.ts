import { StudioError, readStudioImage } from "@/lib/adStudio";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  try {
    const { buf } = readStudioImage(q.get("id") || "", q.get("f") || "");
    return new Response(new Uint8Array(buf), { headers: {
      "Content-Type": "image/png", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    return Response.json({ error: error instanceof StudioError ? error.message : "Could not load image." }, { status: error instanceof StudioError ? error.status : 500 });
  }
}
