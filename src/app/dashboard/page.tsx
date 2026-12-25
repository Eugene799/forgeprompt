import Link from "next/link";
import { redirect } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import DeleteProjectButton from "@/components/DeleteProjectButton";
import { getCurrentUser } from "@/lib/auth";
import { listProjects } from "@/lib/db";
import { contentType, formatOption, optionLabel, IMAGE_MODELS, VIDEO_MODELS } from "@/lib/options";
import { formatDuration } from "@/lib/format";

export default async function DashboardPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const projects = await listProjects(user.id);

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <Sidebar userName={user.name} userEmail={user.email} />
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8 lg:py-10">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs font-semibold tracking-[0.2em] text-accent uppercase">Dashboard</p>
              <h1 className="mt-1 text-2xl font-bold text-white">Welcome back, {user.name.split(" ")[0]}.</h1>
              <p className="mt-1 text-sm text-slate-400">Your productions, ready to open and edit.</p>
            </div>
            <Link href="/projects/new" className="btn btn-primary px-5 py-2.5">
              ✨ New Project
            </Link>
          </div>

          {projects.length === 0 ? (
            <div className="card flex flex-col items-center px-6 py-16 text-center">
              <div className="mb-4 text-4xl">🎬</div>
              <h2 className="text-lg font-semibold text-white">No projects yet</h2>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">
                Start with one idea. Describe the story you want to tell, and PromptForge will build the script,
                prompts, storyboard, and narration timeline for you.
              </p>
              <Link href="/projects/new" className="btn btn-primary mt-6 px-5 py-2.5">
                Create your first project
              </Link>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {projects.map((p) => {
                const ct = contentType(p.contentType);
                const fmt = formatOption(p.contentType, p.format);
                const total = p.blueprint?.scenes.reduce((a, s) => a + s.durationSec, 0) ?? p.durationSec;
                return (
                  <div key={p.id} className="card relative p-5 transition hover:border-accent/50">
                    <div className="absolute top-4 right-4 z-10">
                      <DeleteProjectButton projectId={p.id} title={p.title} />
                    </div>
                    <Link href={`/projects/${p.id}`} className="group block">
                      <div className="mb-3 pr-20">
                        <h2 className="text-base font-semibold text-white group-hover:text-accent">{p.title}</h2>
                      </div>
                      <p className="mb-4 line-clamp-2 text-sm leading-relaxed text-slate-400">
                        {p.blueprint?.logline ?? p.idea}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <span className="chip">{ct.label}</span>
                        <span className="chip">{fmt.label}</span>
                        <span className="chip">{p.blueprint?.scenes.length ?? 0} scenes</span>
                        <span className="chip">{formatDuration(total)}</span>
                        <span className="chip">{p.aspectRatio}</span>
                        <span className="chip">{optionLabel(IMAGE_MODELS, p.targetImageModel)}</span>
                        <span className="chip">{optionLabel(VIDEO_MODELS, p.targetVideoModel)}</span>
                      </div>
                      <div className="mt-4 text-[11px] text-slate-500">
                        Updated {new Date(p.updatedAt).toLocaleString()}
                      </div>
                    </Link>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
