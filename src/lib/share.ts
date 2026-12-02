import type { DayPlan, Intensity, Season } from "@/lib/types";

export interface SharePayload {
  v: 1;
  title: string;
  days: DayPlan[];
  season: Season | "auto";
  intensityPreset: Intensity | null;
  groupSize: number;
}

export function encodeSharePayload(payload: SharePayload): string {
  const json = JSON.stringify(payload);
  return btoa(unescape(encodeURIComponent(json)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function decodeSharePayload(token: string): SharePayload | null {
  try {
    const normalized = token.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const json = decodeURIComponent(escape(atob(padded)));
    const data = JSON.parse(json) as SharePayload;
    if (data.v !== 1 || !Array.isArray(data.days)) return null;
    return data;
  } catch {
    return null;
  }
}

export function buildShareUrl(payload: SharePayload): string {
  const token = encodeSharePayload(payload);
  if (typeof window === "undefined") return `/?r=${token}`;
  const url = new URL(window.location.href);
  url.searchParams.set("r", token);
  return url.toString();
}
