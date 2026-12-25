import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readJsonObject, stringField } from "@/lib/request";
import { rateLimitResponse } from "@/lib/rate-limit";
import { PageFetchError, fetchReadablePage } from "@/lib/safe-fetch";
import { buildIdeaFromPage } from "@/lib/url-text";

/** Reads a web page and turns its text into a project idea for the AI writer. */
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const limited = await rateLimitResponse(req, "url-to-prompt", 10, 60_000);
  if (limited) return limited;

  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const url = stringField(body, "url").trim();
  if (!url) return NextResponse.json({ error: "Enter a web link." }, { status: 400 });

  try {
    const page = await fetchReadablePage(url);
    return NextResponse.json({
      url: page.url,
      title: page.title,
      idea: buildIdeaFromPage(page.title, page.text, page.url),
    });
  } catch (err) {
    if (err instanceof PageFetchError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("URL to prompt failed", err);
    return NextResponse.json({ error: "Could not read that link. Please try again." }, { status: 500 });
  }
}
