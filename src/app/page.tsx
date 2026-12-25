import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";

const FEATURES = [
  { icon: "✍️", title: "AI Scriptwriter", text: "Turn one idea into a hook, plot, characters, dialogue, and a scene-by-scene script." },
  { icon: "🎨", title: "Image Prompt Lab", text: "Get a detailed prompt for every scene, adapted to FLUX, Midjourney, Stable Diffusion, or GPT Image." },
  { icon: "🎥", title: "Video Prompt Director", text: "Get camera, motion, lighting, timing, and sound directions for image-to-video tools." },
  { icon: "🎞️", title: "Storyboard Studio", text: "Reorder, split, and edit scenes on cards. Copy any prompt in one click." },
  { icon: "🎙️", title: "Narration Studio", text: "Get a timed narration script with speaking-time checks for every scene." },
  { icon: "📦", title: "Export Packages", text: "Export the full production as Markdown or JSON, ready for your team." },
];

export default async function Home() {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");

  return (
    <main className="relative min-h-screen overflow-hidden">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(ellipse_at_top,rgba(255,138,61,0.16),transparent_65%)]" />
      <header className="relative mx-auto flex max-w-6xl items-center justify-between px-6 py-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-base font-black text-black">P</span>
          <span className="text-sm font-bold tracking-[0.18em] text-white">PROMPTFORGE</span>
          <span className="chip hidden sm:inline-flex">AI Studio · V1</span>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/login" className="btn btn-ghost btn-sm">
            Sign in
          </Link>
          <Link href="/signup" className="btn btn-primary btn-sm">
            Start creating
          </Link>
        </div>
      </header>

      <section className="relative mx-auto max-w-4xl px-6 pt-16 pb-14 text-center">
        <p className="mb-5 text-xs font-semibold tracking-[0.3em] text-accent uppercase">The AI Creative Director &amp; Filmmaking Studio</p>
        <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-6xl">
          From one idea to a complete{" "}
          <span className="bg-gradient-to-r from-accent to-amber-200 bg-clip-text text-transparent">AI production.</span>
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-slate-400 sm:text-lg">
          Describe your story. PromptForge builds the script, the scenes, the image prompts, the video prompts, the
          storyboard, and the narration timeline. Edit any part without starting over.
        </p>
        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <Link href="/signup" className="btn btn-primary px-6 py-3 text-base">
            Create your first project
          </Link>
          <Link href="/login" className="btn btn-ghost px-6 py-3 text-base">
            I have an account
          </Link>
        </div>
        <p className="mt-4 text-xs text-slate-500">Planning and prompt studio. No image or video generation yet.</p>
      </section>

      <section className="relative mx-auto max-w-6xl px-6 pb-20">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="card p-5">
              <div className="mb-3 text-2xl">{f.icon}</div>
              <h2 className="mb-1.5 text-sm font-semibold text-white">{f.title}</h2>
              <p className="text-sm leading-relaxed text-slate-400">{f.text}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="relative border-t border-line py-8 text-center text-xs text-slate-500">
        Idea → Script → Scenes → Image prompts → Video prompts → Storyboard → Narration → Export
      </footer>
    </main>
  );
}
