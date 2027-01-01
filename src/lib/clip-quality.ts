/**
 * Video clip quality choices and the VideoGen credit estimate for each one.
 * Rates come from the VideoGen credit rate card: AI video costs 5, 10, 50,
 * and 100 credits per second for LOW, STANDARD, HIGH, and MAX.
 * This module is client-safe, so the Storyboard card and server tests share it.
 */

export const CLIP_QUALITIES = [
  { value: "LOW", label: "Low", creditsPerSecond: 5, blurb: "Fast drafts. Lowest cost." },
  { value: "STANDARD", label: "Standard", creditsPerSecond: 10, blurb: "Balanced quality and cost." },
  { value: "HIGH", label: "High", creditsPerSecond: 50, blurb: "Premium quality for publishing." },
  { value: "MAX", label: "Max", creditsPerSecond: 100, blurb: "Highest quality. Highest cost." },
] as const;

export type ClipQuality = (typeof CLIP_QUALITIES)[number]["value"];

export const DEFAULT_CLIP_QUALITY: ClipQuality = "STANDARD";

export function isClipQuality(value: unknown): value is ClipQuality {
  return typeof value === "string" && CLIP_QUALITIES.some((tier) => tier.value === value);
}

export function clipQualityInfo(quality: ClipQuality): (typeof CLIP_QUALITIES)[number] {
  return CLIP_QUALITIES.find((tier) => tier.value === quality) ?? CLIP_QUALITIES[1];
}

/** Estimated VideoGen credits for one clip at the given quality and length. */
export function clipCreditEstimate(quality: ClipQuality, durationSec: number): number {
  const seconds = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 0;
  return seconds * clipQualityInfo(quality).creditsPerSecond;
}
