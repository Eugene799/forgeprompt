"use client";

import {
  applyContinuityToPrompts,
  continuityIssues,
  ensureContinuity,
  inferCharacterIds,
  isVisualCharacter,
  styleLockFor,
} from "@/lib/continuity";
import { uid } from "@/lib/format";
import type { ContinuityLocation } from "@/lib/types";
import type { PanelProps } from "./types";

export default function ContinuityPanel({ project, updateBlueprint, busy }: PanelProps) {
  const bp = project.blueprint;
  if (!bp) return <p className="text-sm text-slate-400">No blueprint yet.</p>;

  const continuity = bp.continuity;
  const issues = continuityIssues(bp);

  function createLock() {
    updateBlueprint((b) => ensureContinuity(b, project), true);
  }

  function updateStyle(value: string) {
    updateBlueprint((b) => {
      const current = b.continuity ?? { style: "", locations: [] };
      return { ...b, continuity: { ...current, style: value } };
    });
  }

  function useProjectStyle() {
    updateBlueprint((b) => {
      const current = b.continuity ?? { style: "", locations: [] };
      return { ...b, continuity: { ...current, style: styleLockFor(project) } };
    });
  }

  function updateCharacter(id: string, field: "appearance" | "wardrobe", value: string) {
    updateBlueprint((b) => ({
      ...b,
      characters: b.characters.map((c) => (c.id === id ? { ...c, [field]: value } : c)),
    }));
  }

  function updateLocation(id: string, patch: Partial<ContinuityLocation>) {
    updateBlueprint((b) => {
      const current = b.continuity;
      if (!current) return b;
      return {
        ...b,
        continuity: {
          ...current,
          locations: current.locations.map((loc) => (loc.id === id ? { ...loc, ...patch } : loc)),
        },
      };
    });
  }

  function addLocation() {
    updateBlueprint((b) => {
      const current = b.continuity ?? { style: styleLockFor(project), locations: [] };
      return {
        ...b,
        continuity: {
          ...current,
          locations: [
            ...current.locations,
            { id: uid("loc"), name: "New location", description: "" },
          ],
        },
      };
    }, true);
  }

  function removeLocation(id: string) {
    updateBlueprint((b) => {
      const current = b.continuity;
      if (!current) return b;
      return { ...b, continuity: { ...current, locations: current.locations.filter((loc) => loc.id !== id) } };
    }, true);
  }

  function toggleCharacter(sceneId: string, characterId: string) {
    updateBlueprint((b) => ({
      ...b,
      scenes: b.scenes.map((s) => {
        if (s.id !== sceneId) return s;
        const current = s.characterIds ?? inferCharacterIds(s, b.characters);
        const next = current.includes(characterId)
          ? current.filter((id) => id !== characterId)
          : [...current, characterId];
        return { ...s, characterIds: next };
      }),
    }));
  }

  function applyLocks() {
    if (
      !window.confirm(
        "Rebuild all image and video prompts from the scene content and the current locks? Manual prompt edits will be replaced. The current state is saved in History first.",
      )
    ) {
      return;
    }
    updateBlueprint((b) => {
      const next = {
        ...b,
        continuity: b.continuity ?? { style: styleLockFor(project), locations: [] },
        scenes: b.scenes.map((scene) => ({
          ...scene,
          characterIds: scene.characterIds ?? inferCharacterIds(scene, b.characters),
        })),
      };
      applyContinuityToPrompts(next, project);
      return next;
    }, true);
  }

  const visualCharacters = bp.characters.filter(isVisualCharacter);

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">AI Continuity Director</h2>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Locks each character&apos;s look, each location, and the visual style. The locked details are added to
          every scene prompt so characters, outfits, places, and style stay the same from scene 1 to the last shot.
          Editing a lock does not rewrite old prompts until you click Apply locks.
        </p>

        {!continuity ? (
          <div className="mt-4">
            <button type="button" onClick={createLock} disabled={busy !== null} className="btn btn-primary btn-sm">
              Create continuity lock
            </button>
            <p className="mt-2 text-xs text-slate-500">
              This adds the project style, maps characters to scenes by name, and lets you edit locations. Click
              Apply locks to update the scene prompts.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <div>
              <label className="label" htmlFor="continuity-style">
                Style lock
              </label>
              <textarea
                id="continuity-style"
                className="textarea text-xs"
                rows={2}
                value={continuity.style}
                onChange={(e) => updateStyle(e.target.value)}
                placeholder="Palette, lens, lighting, and finish kept across every scene"
              />
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={useProjectStyle} disabled={busy !== null} className="btn btn-ghost btn-sm">
                  Use project style
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={applyLocks} disabled={busy !== null} className="btn btn-primary btn-sm">
                Apply locks to all scene prompts
              </button>
              <span className="text-xs text-slate-500">Rebuilds every image and video prompt with the current locks.</span>
            </div>
          </div>
        )}

        <div className="mt-4 border-t border-line pt-4">
          {issues.length === 0 ? (
            <p className="text-sm text-emerald-300">✓ No continuity conflicts found.</p>
          ) : (
            <div>
              <div className="text-xs font-semibold tracking-wider text-amber-300 uppercase">
                {issues.length} continuity {issues.length === 1 ? "check" : "checks"} to review
              </div>
              <ul className="mt-2 space-y-1.5 text-sm text-amber-100">
                {issues.map((issue, index) => (
                  <li key={`${issue.sceneId ?? "project"}-${index}`} className="flex gap-2 leading-relaxed">
                    <span aria-hidden="true" className="text-amber-400">
                      ⚠
                    </span>
                    <span>{issue.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {continuity && (
        <>
          <section className="card p-5">
            <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Character locks</h2>
            <p className="mt-1 mb-4 text-xs text-slate-500">
              Appearance and wardrobe are copied into every prompt for a scene where the character is mapped.
            </p>
            {bp.characters.length === 0 ? (
              <p className="text-sm text-slate-400">No characters yet. Regenerate the blueprint or add characters in Script Studio.</p>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {bp.characters.map((c) => {
                  const visual = isVisualCharacter(c);
                  return (
                    <div key={c.id} className="rounded-lg border border-line bg-panel2/40 p-4">
                      <div className="mb-2 flex items-baseline justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-white">{c.name || "Unnamed character"}</span>
                          <span className="ml-2 text-xs text-slate-500">{c.role}</span>
                        </div>
                        {!visual && <span className="chip">Off-camera</span>}
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label className="label">Appearance</label>
                          <textarea
                            className="textarea text-xs"
                            rows={2}
                            value={c.appearance}
                            onChange={(e) => updateCharacter(c.id, "appearance", e.target.value)}
                            aria-label={`${c.name || "Character"} appearance lock`}
                          />
                        </div>
                        <div>
                          <label className="label">Wardrobe</label>
                          <textarea
                            className="textarea text-xs"
                            rows={2}
                            value={c.wardrobe}
                            onChange={(e) => updateCharacter(c.id, "wardrobe", e.target.value)}
                            aria-label={`${c.name || "Character"} wardrobe lock`}
                          />
                        </div>
                      </div>
                      {!visual && (
                        <p className="mt-2 text-[11px] text-slate-500">Off-camera characters are not added to image or video prompts.</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="card p-5">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Location locks</h2>
              <button type="button" onClick={addLocation} disabled={busy !== null} className="btn btn-ghost btn-sm">
                ＋ Add location
              </button>
            </div>
            <p className="mb-4 text-xs text-slate-500">
              With one location, every scene uses it. With more, a scene gets the locations named in its text.
            </p>
            {continuity.locations.length === 0 ? (
              <p className="text-sm text-slate-400">
                No locations locked yet. Add one so scenes set there keep the same visual details.
              </p>
            ) : (
              <div className="space-y-3">
                {continuity.locations.map((loc, index) => (
                  <div key={loc.id} className="rounded-lg border border-line bg-panel2/40 p-4">
                    <div className="flex items-center gap-2">
                      <input
                        className="input font-semibold"
                        value={loc.name}
                        onChange={(e) => updateLocation(loc.id, { name: e.target.value })}
                        aria-label={`Location ${index + 1} name`}
                        placeholder="Location name"
                      />
                      <button
                        type="button"
                        onClick={() => removeLocation(loc.id)}
                        disabled={busy !== null}
                        className="btn btn-ghost btn-sm text-red-300"
                        aria-label={`Remove location ${loc.name || index + 1}`}
                      >
                        Remove
                      </button>
                    </div>
                    <div className="mt-3">
                      <label className="label">Visual details</label>
                      <textarea
                        className="textarea text-xs"
                        rows={2}
                        value={loc.description}
                        onChange={(e) => updateLocation(loc.id, { description: e.target.value })}
                        placeholder="Architecture, materials, colors, light, weather…"
                        aria-label={`Location ${index + 1} description`}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card p-5">
            <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Scene character map</h2>
            <p className="mt-1 mb-4 text-xs text-slate-500">
              Choose who appears on screen in each scene. Only checked characters get their lock added to that scene.
            </p>
            {visualCharacters.length === 0 ? (
              <p className="text-sm text-slate-400">No on-screen characters to map.</p>
            ) : (
              <div className="divide-y divide-line">
                {bp.scenes.map((scene, index) => {
                  const selected = scene.characterIds ?? inferCharacterIds(scene, bp.characters);
                  return (
                    <div key={scene.id} className="py-3 first:pt-0 last:pb-0">
                      <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span className="font-mono text-xs font-semibold text-accent">
                          SCENE {String(index + 1).padStart(2, "0")}
                        </span>
                        <span className="text-sm font-medium text-slate-200">{scene.title || "Untitled scene"}</span>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-2">
                        {visualCharacters.map((c) => (
                          <label key={c.id} className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
                            <input
                              type="checkbox"
                              className="accent-accent"
                              checked={selected.includes(c.id)}
                              onChange={() => toggleCharacter(scene.id, c.id)}
                            />
                            {c.name || "Unnamed character"}
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
