import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { downloadClipVideo, getClipRow } from "@/lib/clips";

/** Parses one HTTP byte range. Returns null when the header is not a single valid range. */
function parseRange(header: string, total: number): { start: number; end: number } | "invalid" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(Number(rawEnd), total - 1) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return "invalid";
  }
  if (start < 0 || start >= total || start > end) return "invalid";
  return { start, end };
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string; clipId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id, clipId } = await params;
  try {
    const clip = await getClipRow(user.id, id, clipId);
    if (!clip) return NextResponse.json({ error: "Clip not found." }, { status: 404 });
    const video = await downloadClipVideo(clip.storage_path);
    if (!video) {
      return NextResponse.json(
        { error: "The clip video is missing from storage. Generate the clip again." },
        { status: 404 },
      );
    }

    const total = video.bytes.byteLength;
    const range = req.headers.get("range");
    const parsed = range ? parseRange(range, total) : null;
    if (parsed === "invalid") {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${total}`, "Accept-Ranges": "bytes" },
      });
    }

    const headers: Record<string, string> = {
      "Content-Type": video.mimeType,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    };
    if (new URL(req.url).searchParams.has("download")) {
      const ext = video.mimeType === "video/webm" ? "webm" : "mp4";
      headers["Content-Disposition"] = `attachment; filename="clip-${clip.id}.${ext}"`;
    }

    if (parsed) {
      const slice = video.bytes.slice(parsed.start, parsed.end + 1);
      const copy = new ArrayBuffer(slice.byteLength);
      new Uint8Array(copy).set(slice);
      headers["Content-Length"] = String(slice.byteLength);
      headers["Content-Range"] = `bytes ${parsed.start}-${parsed.end}/${total}`;
      return new Response(copy, { status: 206, headers });
    }

    const copy = new ArrayBuffer(total);
    new Uint8Array(copy).set(video.bytes);
    headers["Content-Length"] = String(total);
    return new Response(copy, { status: 200, headers });
  } catch (err) {
    console.error("Clip video load failed", err);
    return NextResponse.json({ error: "Could not load the clip video. Please try again." }, { status: 500 });
  }
}
