import {
  createElement,
  LayoutDashboard,
  FileLock2,
  FileKey2,
  Vault,
  KeyRound,
  Settings,
  ArrowUpRight,
  ArrowRight,
  HardDrive,
  Plus,
  History,
  LockKeyhole,
  LockKeyholeOpen,
  ShieldCheck,
  FolderOpen,
  Files,
  Image,
  Download,
  Check,
  Trash2,
  X,
  ChevronRight,
  ChevronDown,
  Menu,
  Monitor,
  Clock3,
  Layers,
  Import,
  Upload,
  Info,
  CircleCheck,
  CircleAlert,
  Database,
  ArchiveRestore,
  Package,
  Activity,
} from "lucide";
import { backed, used, activity } from "./store.ts";
import type { Vault as KeyVault } from "./keys.ts";
const icons = {
  LayoutDashboard,
  FileLock2,
  FileKey2,
  Vault,
  KeyRound,
  Settings,
  ArrowUpRight,
  ArrowRight,
  HardDrive,
  Plus,
  History,
  LockKeyhole,
  LockKeyholeOpen,
  ShieldCheck,
  FolderOpen,
  Files,
  Image,
  Download,
  Check,
  Trash2,
  X,
  ChevronRight,
  ChevronDown,
  Menu,
  Monitor,
  Clock3,
  Layers,
  Import,
  Upload,
  Info,
  CircleCheck,
  CircleAlert,
  Database,
  ArchiveRestore,
  Package,
  Activity,
};
export type Icon = keyof typeof icons;
export function icon(id: Icon, size = 18) {
  return createElement(icons[id], {
    width: size,
    height: size,
    "stroke-width": 1.75,
    "aria-hidden": "true",
  }).outerHTML;
}
export const esc = (v: unknown) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
export function bytes(n: number) {
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < 3) {
    i++;
    n /= 1024;
  }
  return `${Number(n.toFixed(i ? 1 : 0))} ${units[i]}`;
}
export const pages = {
  dashboard: [
    "Dashboard",
    "LayoutDashboard",
    "Your local vaults and conversion activity.",
  ],
  encode: [
    "Encode",
    "FileLock2",
    "Encrypt files and embed them in lossless PNG containers.",
  ],
  decode: [
    "Decode",
    "FileKey2",
    "Verify a container set and restore your files as a ZIP.",
  ],
  vaults: [
    "Vault Manager",
    "Vault",
    "View and unlock the vaults on this browser.",
  ],
  keys: [
    "Key Manager",
    "KeyRound",
    "Manage encrypted backups and recovery keys.",
  ],
  settings: [
    "Settings",
    "Settings",
    "Control this browser’s privacy and session preferences.",
  ],
} as const;
export type Page = keyof typeof pages;
export function btn(
  action: string,
  label: string,
  symbol?: Icon,
  cls = "outlineBtn",
) {
  return `<button type="button" data-action="${action}" class="btn ${cls}">${symbol ? icon(symbol, 17) : ""}${label}</button>`;
}
export function layout(page: Page, open: boolean, body: string) {
  const tabs = Object.entries(pages)
    .map(
      ([id, [name, sym]], i) => `
 ${i === 0 ? "<small>Workspace</small>" : i === 3 ? "<small>Management</small>" : ""}
 <button data-action="go:${id}" ${page === id ? 'aria-current="page"' : ""}>${icon(sym, 19)}${name}</button>`,
    )
    .join("");
  return `<aside><div class="brand"><img src="/logo.svg" alt="" width="35" height="35">StegoVault</div>
 <nav>${tabs}</nav>
 <div class="sideFoot"><div class="row">${icon("Monitor", 19)} This device</div><p>Keys stay in this browser.</p></div></aside>
 <div class="workspace"><header><button class="mobile" data-action="menu" aria-label="Toggle navigation">${icon("Menu", 22)}</button><span class="crumb">Workspace ${icon("ChevronRight", 14)}</span> ${pages[page][0]}
 <div class="right row"><span class="local"><i></i> Local only</span><span class="divider"></span>
 ${open ? btn("lock", "Lock vault", "LockKeyhole", "quiet") : '<span class="row muted">' + icon("LockKeyhole", 16) + "Locked</span>"}</div></header>
 <main><div class="pageTop"><div><h1>${pages[page][0]}</h1><p>${pages[page][2]}</p></div>${["dashboard", "keys", "vaults"].includes(page) ? btn("new", "New vault", "Plus", "primary") : ""}</div>${body}</main></div>`;
}

function art(encode: boolean) {
  const color = encode ? "#254536" : "#354468",
    light = encode ? "#ecffc9" : "#f3f5ff",
    mid = encode ? "#b3e36b" : "#aebff6";
  const top = "M20 43 89 8 158 43 89 79Z";
  const hatch = Array.from(
    { length: 18 },
    (_, i) => `<path d="M${23 + i * 3.7} ${45 + i * 1.9}v9"/>`,
  ).join("");
  const plate = (y: number, fill: string) =>
    `<g transform="translate(0 ${y})"><path fill="${mid}" d="M20 43v10l69 36 69-36V43L89 79Z"/><path d="M89 79v10"/>${hatch}<path fill="${fill}" d="${top}"/></g>`;
  return `<svg class="art" aria-hidden="true" viewBox="0 0 180 160" fill="none" stroke="${color}" stroke-linejoin="round" stroke-width="1.5">
 <path stroke-dasharray="3 4" stroke-width="1" d="M0 99 114 157M68 158l110-56M1 63 121 3M61 4l118 60M20 40v80M158 40v80"/>
 <path stroke="none" fill="${mid}" d="M14 109 84 73 154 109 84 145Z"/>
 ${plate(50, mid)}${plate(encode ? 26 : 34, light)}
 ${encode ? plate(2, light) + `<g transform="matrix(1 .52 -1 .52 89 45)" fill="${color}"><rect x="-15" y="-5" width="30" height="23" rx="4"/><path d="M-9-4v-5a9 9 0 0 1 18 0v5" fill="none" stroke-width="4"/><circle cy="5" r="3" fill="${light}"/><path d="M0 6v6" stroke="${light}" stroke-width="3"/></g>` : `<path d="M20 77 3 51 72 16 89 42 158 77 175 51 106 16 89 42" fill="${mid}"/><path d="M20 77 89 42 158 77 89 112Z" fill="${color}"/><path fill="${light}" d="M89 112 20 77 4 96 73 132Z M89 112 158 77 174 96 105 132Z"/><path fill="${mid}" d="M99 88 72 74V44L55 53 83 6 119 21 119 33 99 26Z"/><path fill="${light}" d="M82 95V39L55 53V41L89 3 124 6V19L98 31V86Z"/><path d="M89 3 83 6M55 53 82 39M98 31 124 19"/>`}
 <path d="M21 12v12m-6-6h12M157 119v12m-6-6h12"/></svg>`;
}
export function dashboard(vaults: KeyVault[]) {
  const backedUp = vaults.filter((v) => backed(v.id)).length;
  const metrics: [Icon, string, string][] = [
    ["Vault", "Local vaults", String(vaults.length)],
    [
      "Layers",
      "Containers created",
      String(Number(localStorage.getItem("sv1:count"))),
    ],
    ["HardDrive", "Local storage", bytes(used())],
  ];
  const events = activity();
  return `<section class="grid gap-4 md:grid-cols-2">
 ${[true, false]
   .map(
     (
       e,
     ) => `<button class="action ${e ? "lime" : "blue"}" data-action="go:${e ? "encode" : "decode"}"><span class="circle">${icon("ArrowUpRight", 20)}</span>
 <strong>${e ? "Encode files" : "Decode files"}</strong>
 <span>${e ? "Create encrypted containers" : "Restore original files"}</span>${art(e)}</button>`,
   )
   .join("")}</section>
 <section class="stats grid grid-cols-3 gap-4 my-5">${metrics.map(([i, l, n]) => `<div class="panel stat"><span class="tile">${icon(i, 21)}</span><div><p>${l}</p><b>${n}</b></div></div>`).join("")}</section>
 <section class="lower"><div class="panel"><div class="panelHead"><h2>${icon("History", 19)} Recent activity</h2>${events.length ? btn("clear", "Clear", undefined, "textBtn") : ""}</div>
 ${events.length ? events.map((e) => `<div class="event"><span class="tile">${icon(e.op === "encode" ? "FileLock2" : "FileKey2")}</span><div>${e.op === "encode" ? "Encoded" : "Decoded"} · ${Number(e.parts)} part${e.parts === 1 ? "" : "s"}<p>${esc(new Date(e.time).toLocaleString())}</p></div><span class="right">${bytes(Number(e.bytes))}</span></div>`).join("") : `<div class="empty"><span class="tile">${icon("Activity", 25)}</span><b>No conversions yet</b><p>Completed conversions will appear here.</p></div>`}</div>
 <div class="panel"><div class="panelHead"><h2>${icon("KeyRound", 19)} Key backups</h2></div>
 <div class="backup">${vaults.length ? `<b>${backedUp} of ${vaults.length} backups requested or imported</b><progress max="${vaults.length}" value="${backedUp}"></progress><p>Keep your encrypted backups separate from your password.</p>` : `<b>Set up your first vault</b><p>Create a local key pair and save an encrypted recovery backup.</p>`}
 <button data-action="${vaults.length ? "go:keys" : "new"}" class="link">${vaults.length ? "Manage keys" : "Create vault"} ${icon("ArrowRight", 16)}</button></div></div></section>`;
}
