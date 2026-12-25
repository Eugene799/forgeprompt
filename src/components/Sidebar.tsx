"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const PROJECT_TOOLS = [
  "✍️ Script Studio",
  "🎨 Image Prompt Lab",
  "🎥 Video Prompt Director",
  "🎞️ Storyboard Studio",
  "🎙️ Narration Studio",
  "📦 Export",
];

export default function Sidebar({ userName, userEmail }: { userName: string; userEmail: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  // Close the mobile menu when the page changes.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // Escape closes the mobile menu and returns focus to its button. Growing to the
  // desktop width also closes it, so it is not still open if the window gets narrow again.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        menuButton.current?.focus();
      }
    }
    const desktop = window.matchMedia("(min-width: 768px)");
    function onBreakpoint(e: MediaQueryListEvent) {
      if (e.matches) setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    desktop.addEventListener("change", onBreakpoint);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      desktop.removeEventListener("change", onBreakpoint);
    };
  }, [open]);

  async function logout() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } catch {
      setBusy(false);
    }
  }

  const isDashboard = pathname === "/dashboard";
  const isNew = pathname === "/projects/new";

  return (
    <>
      {/* Below tablet width: sticky top bar with a menu button. */}
      <header className="sticky top-0 z-40 border-b border-line bg-panel/95 backdrop-blur md:hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <Link href="/dashboard" onClick={() => setOpen(false)} className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-base font-black text-black">
              P
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-xs font-bold tracking-[0.16em] text-white">PROMPTFORGE</span>
              <span className="block text-[10px] tracking-wider text-slate-500 uppercase">AI Studio</span>
            </span>
          </Link>
          <button
            ref={menuButton}
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls="mobile-menu"
            className="btn btn-ghost btn-sm shrink-0"
          >
            <span aria-hidden="true">{open ? "✕" : "☰"}</span>
            {open ? "Close" : "Menu"}
          </button>
        </div>

        {open && (
          <div id="mobile-menu" className="max-h-[calc(100dvh-4rem)] overflow-y-auto border-t border-line px-4 py-3">
            <nav aria-label="Main navigation" className="flex flex-col gap-1">
              <Link
                href="/dashboard"
                onClick={() => setOpen(false)}
                className={`nav-link ${isDashboard ? "nav-link-active" : ""}`}
              >
                <span aria-hidden="true">🏠</span> Dashboard
              </Link>
              <Link
                href="/projects/new"
                onClick={() => setOpen(false)}
                className={`nav-link ${isNew ? "nav-link-active" : ""}`}
              >
                <span aria-hidden="true">✨</span> New Project
              </Link>
              <Link
                href="/account"
                onClick={() => setOpen(false)}
                className={`nav-link ${pathname === "/account" ? "nav-link-active" : ""}`}
              >
                <span aria-hidden="true">👤</span> Account
              </Link>
            </nav>

            <div className="mt-3 border-t border-line pt-3">
              <div className="mb-1.5 px-3 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">Project tools</div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 px-3 text-xs leading-relaxed text-slate-500">
                {PROJECT_TOOLS.map((tool) => (
                  <p key={tool}>{tool}</p>
                ))}
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
              <div className="min-w-0 px-1">
                <div className="truncate text-sm font-medium text-slate-200">{userName}</div>
                <div className="truncate text-xs text-slate-500">{userEmail}</div>
              </div>
              <button type="button" onClick={logout} disabled={busy} className="btn btn-ghost btn-sm shrink-0">
                {busy ? "Signing out…" : "Sign out"}
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Tablet width and up: full sidebar. */}
      <aside className="hidden w-56 shrink-0 flex-col border-r border-line bg-panel/60 p-4 md:sticky md:top-0 md:flex md:h-screen md:overflow-y-auto">
        <Link href="/dashboard" className="mb-6 flex items-center gap-2.5 px-1">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-base font-black text-black">P</span>
          <div className="leading-tight">
            <div className="text-xs font-bold tracking-[0.16em] text-white">PROMPTFORGE</div>
            <div className="text-[10px] tracking-wider text-slate-500 uppercase">AI Studio</div>
          </div>
        </Link>

        <nav aria-label="Main navigation" className="flex flex-1 flex-col gap-1">
          <Link href="/dashboard" className={`nav-link ${isDashboard ? "nav-link-active" : ""}`}>
            <span aria-hidden="true">🏠</span> Dashboard
          </Link>
          <Link href="/projects/new" className={`nav-link ${isNew ? "nav-link-active" : ""}`}>
            <span aria-hidden="true">✨</span> New Project
          </Link>
          <Link href="/account" className={`nav-link ${pathname === "/account" ? "nav-link-active" : ""}`}>
            <span aria-hidden="true">👤</span> Account
          </Link>
          <div className="mt-4 mb-1 px-3 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">Project tools</div>
          <div className="space-y-1 px-3 text-xs leading-relaxed text-slate-500">
            {PROJECT_TOOLS.map((tool) => (
              <p key={tool}>{tool}</p>
            ))}
          </div>
        </nav>

        <div className="mt-4 border-t border-line pt-4">
          <div className="mb-3 px-1">
            <div className="truncate text-sm font-medium text-slate-200">{userName}</div>
            <div className="truncate text-xs text-slate-500">{userEmail}</div>
          </div>
          <button type="button" onClick={logout} disabled={busy} className="btn btn-ghost btn-sm w-full">
            {busy ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </aside>
    </>
  );
}
