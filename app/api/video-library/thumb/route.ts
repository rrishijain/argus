import { LibraryError, thumbnail } from "@/lib/videoLibrary";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  try {
    const buf = await thumbnail(new URL(req.url).searchParams.get("id") || "");
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    return Response.json({ error: error instanceof LibraryError ? error.message : "No thumbnail." }, { status: error instanceof LibraryError ? error.status : 500 });
  }
}
