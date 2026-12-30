export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Dec 30, 2026 */
export const shortDate = (value: string, timeZone?: string) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone });
/** Dec 30, 2026, 7:52 AM */
export const exactDate = (value: string, timeZone?: string) => new Date(value).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone });

/** The calendar day it is now at that place, moved by some days: 2026-12-30 */
export function dayAt(timeZone: string, offset = 0) {
  const [year, month, day] = new Date().toLocaleDateString("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
}
export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
