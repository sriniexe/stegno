import { parseBackup, type Vault, check } from "./keys.ts";
const prefix = "sv1:key:";
export const readVaults = () =>
  Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .map((k) => {
      const v = parseBackup(localStorage.getItem(k)!);
      check(k === prefix + v.id, "Local vault ID mismatch");
      return v;
    });
export function store(v: Vault) {
  check(
    !localStorage.getItem(prefix + v.id),
    "This vault already exists on this device.",
  );
  localStorage.setItem(prefix + v.id, JSON.stringify(v));
}
export function remove(id: string) {
  localStorage.removeItem(prefix + id);
  localStorage.removeItem("sv1:backup:" + id);
}
export function backed(id: string) {
  return !!localStorage.getItem("sv1:backup:" + id);
}
export function mark(id: string) {
  localStorage.setItem("sv1:backup:" + id, "1");
}
type Event = {
  op: "encode" | "decode";
  time: number;
  bytes: number;
  parts: number;
};
export function activity(): Event[] {
  return JSON.parse(localStorage.getItem("sv1:history") || "[]");
}
export function record(e: Event) {
  if (localStorage.getItem("sv1:private")) return;
  localStorage.setItem(
    "sv1:history",
    JSON.stringify([e, ...activity()].slice(0, 20)),
  );
  if (e.op === "encode")
    localStorage.setItem(
      "sv1:count",
      String(Number(localStorage.getItem("sv1:count")) + e.parts),
    );
}
export function clearHistory() {
  localStorage.removeItem("sv1:history");
  localStorage.removeItem("sv1:count");
}
export function used() {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith("sv1:"))
    .reduce((n, k) => n + 2 * (k.length + localStorage.getItem(k)!.length), 0);
}
