import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { downloadFrameImage, getFrameRow } from "@/lib/frames";

export async function GET(req: Request, { params }: { params: Promise<{ id: string; frameId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id, frameId } = await params;
  try {
    const frame = await getFrameRow(user.id, id, frameId);
    if (!frame) return NextResponse.json({ error: "Frame not found." }, { status: 404 });
    const image = await downloadFrameImage(frame.storage_path);
    if (!image) {
      return NextResponse.json(
        { error: "The frame image is missing from storage. Generate the frame again." },
        { status: 404 },
      );
    }
    const copy = new ArrayBuffer(image.bytes.byteLength);
    new Uint8Array(copy).set(image.bytes);
    const ext = image.mimeType === "image/png" ? "png" : image.mimeType === "image/webp" ? "webp" : "jpg";
    const headers: Record<string, string> = {
      "Content-Type": image.mimeType,
      "Content-Length": String(image.bytes.byteLength),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    };
    if (new URL(req.url).searchParams.has("download")) {
      headers["Content-Disposition"] = `attachment; filename="key-frame-${frame.id}.${ext}"`;
    }
    return new Response(copy, { status: 200, headers });
  } catch (err) {
    console.error("Frame image load failed", err);
    return NextResponse.json({ error: "Could not load the frame image. Please try again." }, { status: 500 });
  }
}
