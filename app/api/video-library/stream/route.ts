import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { LibraryError, resolveVideo } from "@/lib/videoLibrary";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Range-aware so the <video> element can seek and Safari/Chrome start playback fast.
export function GET(req: Request) {
  let abs: string;
  try {
    abs = resolveVideo(new URL(req.url).searchParams.get("id") || "");
  } catch (error) {
    return Response.json({ error: error instanceof LibraryError ? error.message : "Could not load video." }, { status: error instanceof LibraryError ? error.status : 500 });
  }
  const size = fs.statSync(abs).size;
  const type = path.extname(abs).toLowerCase() === ".mov" ? "video/quicktime" : "video/mp4";
  const base = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" };
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    end = Math.min(end, size - 1, start + 8 * 1024 * 1024 - 1);
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    start = Math.max(0, start);
    const stream = Readable.toWeb(fs.createReadStream(abs, { start, end })) as ReadableStream;
    return new Response(stream, { status: 206, headers: { ...base, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
  }
  const stream = Readable.toWeb(fs.createReadStream(abs)) as ReadableStream;
  return new Response(stream, { headers: { ...base, "Content-Length": String(size) } });
}
