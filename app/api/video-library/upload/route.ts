import { NextResponse } from "next/server";
import { LibraryError, listInbox, saveUpload } from "@/lib/videoLibrary";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Body = the raw file (streamed to Auto_Edit/inbox/), ?name=<original file name>.
export async function POST(req: Request) {
  const name = new URL(req.url).searchParams.get("name") || "";
  if (!req.body) return NextResponse.json({ error: "No file." }, { status: 400 });
  try {
    const saved = await saveUpload(name, req.body);
    return NextResponse.json({ saved, inbox: listInbox() }, { status: 201 });
  } catch (error) {
    const status = error instanceof LibraryError ? error.status : 500;
    return NextResponse.json({ error: error instanceof LibraryError ? error.message : "Upload failed." }, { status });
  }
}
