import { OpportunityItem } from "../../lib/supabase/data";

export const STATUS_LABELS: Record<string, string> = { submitted: "Applied", reviewing: "Under review", accepted: "Accepted", declined: "Not selected" };
export const STATUS_SHORT: Record<string, string> = { submitted: "Applied", reviewing: "In review", accepted: "Accepted", declined: "Declined" };
export const STATUS_ORDER = ["submitted", "reviewing", "accepted", "declined"];

const DAY = 86_400_000;

export function friendlyError(cause: unknown, fallback: string): string {
  const message = cause instanceof Error ? cause.message : typeof cause === "object" && cause && "message" in cause ? String((cause as { message: unknown }).message) : "";
  if (/row-level security|permission denied|violates check constraint|schema cache|does not exist|could not find/i.test(message)) {
    return "Database update missing or not allowed. Run the careers SQL files (20261201000100 and 20261202000100) in Supabase, then try again.";
  }
  return message || fallback;
}

export function safeUrl(value?: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const startOfDay = (value: number) => { const date = new Date(value); date.setHours(0, 0, 0, 0); return date.getTime(); };

export type DeadlineInfo = { kind: "none" | "closed" | "soon" | "open"; label: string; days: number | null };

export function deadlineInfo(deadline: string | null): DeadlineInfo {
  if (!deadline) return { kind: "none", label: "", days: null };
  const end = new Date(deadline).getTime();
  if (Number.isNaN(end)) return { kind: "none", label: "", days: null };
  const now = Date.now();
  if (end < now) return { kind: "closed", label: "Closed", days: null };
  const days = Math.round((startOfDay(end) - startOfDay(now)) / DAY);
  if (days <= 0) return { kind: "soon", label: "Closes today", days: 0 };
  if (days === 1) return { kind: "soon", label: "Closes tomorrow", days };
  if (days <= 7) return { kind: "soon", label: `Closes in ${days} days`, days };
  const date = new Date(end);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return { kind: "open", label: `Closes ${date.toLocaleDateString("en", sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" })}`, days };
}

export const isClosed = (item: OpportunityItem) => item.isFilled || deadlineInfo(item.deadline).kind === "closed";
export const closedLabel = (item: OpportunityItem) => (item.isFilled ? "Filled" : "Closed");
export const postedLabel = (time: string) => (time === "0m" ? "Just now" : `${time} ago`);

export function toDateInput(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Skills of the posting that the member also lists in their profile (skills or interests). */
export function matchedSkills(item: OpportunityItem, mySkills: string[]): string[] {
  if (!item.skills.length || !mySkills.length) return [];
  const mine = new Set(mySkills.map(skill => skill.toLowerCase()));
  return item.skills.filter(skill => mine.has(skill.toLowerCase()));
}

export const byNewest = (a: OpportunityItem, b: OpportunityItem) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
const closingRank = (item: OpportunityItem) => (isClosed(item) ? 2 : item.deadline ? 0 : 1);
export const byClosing = (a: OpportunityItem, b: OpportunityItem) => {
  const ra = closingRank(a), rb = closingRank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return new Date(a.deadline as string).getTime() - new Date(b.deadline as string).getTime();
  return byNewest(a, b);
};
export const byMatch = (mySkills: string[]) => (a: OpportunityItem, b: OpportunityItem) => {
  const diff = matchedSkills(b, mySkills).length - matchedSkills(a, mySkills).length;
  return diff !== 0 ? diff : byNewest(a, b);
};
