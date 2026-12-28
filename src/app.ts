import {
  check,
  createVault,
  unlock,
  parseBackup,
  type Session,
  type Vault,
} from "./keys.ts";
import { prepare, type Entry } from "./archive.ts";
import { inspect, plan } from "./container.ts";
import { enlarge, inspectCover, type Cover } from "./png.ts";
import { download, dropped, walk, run, type Output } from "./files.ts";
import {
  store,
  readVaults,
  backed,
  remove,
  record,
  mark,
  clearHistory,
  used,
} from "./store.ts";
import {
  btn,
  esc,
  bytes,
  icon,
  layout,
  dashboard,
  pages,
  type Page,
} from "./ui.ts";
const $ = <T extends HTMLElement = HTMLElement>(s: string) =>
  document.querySelector<T>(s)!;
const root = $("#root"),
  dialog = $<HTMLDialogElement>("#modal"),
  toast = $("#toast");
let page: Page = "dashboard",
  keys: Vault[] = [],
  session: Session | undefined;
let entries: Entry[] = [],
  covers: Cover[] = [],
  parts: File[] = [],
  selected = "",
  required = "",
  single = false,
  compress = false,
  direct = false;
let controller: AbortController | undefined,
  outputs: Output[] = [],
  result = "",
  timer = 0,
  expiry = 0,
  revision = 0;
let previewURL: string | undefined;
function preview(output: Output) {
  previewURL = URL.createObjectURL(output.blob);
  return `<img class="pngPreview" src="${previewURL}" alt="Preview of the first encoded PNG">`;
}
const locked = () => !session || session.id !== selected;
function notify(text: string) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(timer);
  timer = window.setTimeout(() => (toast.hidden = true), 5000);
}
function error(e: unknown) {
  if (e instanceof DOMException && e.name === "AbortError") return;
  const msg =
    e instanceof DOMException && e.name === "QuotaExceededError"
      ? "Not enough storage. Free space or choose a different destination."
      : e instanceof Error
        ? e.message
        : "Could not complete this operation.";
  if (dialog.open && $("#warning")) $("#warning").textContent = msg;
  else notify(msg);
}
function reset() {
  entries = [];
  covers = [];
  parts = [];
  required = "";
  single = false;
  compress = false;
  direct = false;
  result = "";
  outputs = [];
  revision++;
}
function lock() {
  session = undefined;
  controller?.abort();
  outputs = [];
  result = "";
  expiry = 0;
  dialog.close();
  render();
}
function touch() {
  if (session) {
    if (expiry && expiry <= Date.now()) {
      lock();
      return;
    }
    const minutes = Number(localStorage.getItem("sv1:minutes"));
    expiry =
      Date.now() + ([1, 5, 15, 30].includes(minutes) ? minutes : 5) * 60000;
  }
}
for (const name of ["pointerdown", "keydown", "wheel"])
  document.addEventListener(name, touch, { passive: true });
setInterval(() => {
  if (session && expiry <= Date.now()) {
    lock();
    notify("Locked after inactivity.");
  }
}, 1000);
window.addEventListener("pagehide", () => {
  reset();
  lock();
});
window.addEventListener("storage", (e) => {
  if (!e.key || e.key.startsWith("sv1:key:")) lock();
});
function go(next: Page) {
  if (controller || !Object.hasOwn(pages, next)) return;
  if (outputs.length && !confirm("Discard the current download links?")) return;
  reset();
  page = next;
  selected = session?.id || keys[0]?.id || "";
  render();
  window.scrollTo(0, 0);
}
function head(title: string) {
  return `<div class="panelHead"><h2>${title}</h2></div>`;
}
function manager() {
  const keyPage = page === "keys";
  return `<div class="panel">${head(keyPage ? "Recovery keys" : "Local vaults")}
 ${
   keys
     .map(
       (
         v,
       ) => `<div class="event flex-wrap"><span class="tile">${icon(v.id === session?.id ? "LockKeyholeOpen" : "LockKeyhole")}</span>
 <div class="name"><b>${esc(v.name)}</b> · ${v.id === session?.id ? "Unlocked" : "Locked"}<p class="mono">${v.id}</p>
 <p>${backed(v.id) ? "Backup requested or imported" : "Backup needed"}</p></div>
 <div class="row right flex-wrap">${v.id === session?.id ? btn("lock", "Lock", "LockKeyhole") : btn("unlock:" + v.id, "Unlock", "LockKeyholeOpen")}
 ${keyPage ? btn("export:" + v.id, "Backup", "Download") + btn("delete:" + v.id, "Delete", "Trash2", "danger") : btn("use:" + v.id, "Encode", "FileLock2", "primary")}</div></div>`,
     )
     .join("") ||
   `<div class="empty">${icon("Vault", 28)}<b>No local vaults</b><p>Create a vault or import an encrypted backup.</p></div>`
 }
 <div class="pad">${btn("import", "Import backup", "Import")}<input id="recovery" type="file" accept=".stgvkey,application/json" hidden>
 <p class="mt-3">Clearing browser data removes your keys. Keep a verified backup and your password in separate safe places.</p></div></div>`;
}
function settings() {
  return `<div class="panel">${head("Security and privacy")}
 <div class="pad stack">
 <label>Lock after inactivity<select id="minutes">${[1, 5, 15, 30].map((n) => `<option value="${n}" ${n === Number(localStorage.getItem("sv1:minutes") || 5) ? "selected" : ""}>${n} minutes</option>`).join("")}</select></label>
 <label class="row"><input type="checkbox" id="history" ${localStorage.getItem("sv1:private") ? "" : "checked"}>Remember conversion activity and counts</label>
 <p>Records the action, time, size and part count for the last 20 conversions. File contents and names stay out of history.</p>
 <div>${btn("clear", "Clear history and count", "Trash2")}</div>
 <hr><b>Local storage · ${bytes(used())} estimated</b><p>Only encrypted keys, vault names, identifiers, backup status, activity and settings are stored by the app. Downloads use separate disk space.</p>
 <hr><b>StegoVault v1 · Review build</b><p>X25519 · HKDF-SHA-256 · AES-256-GCM. PNG embedding is detectable. Anyone with the public key can create a container, so only open restored files you trust. Independent security review is pending.</p>
 </div></div>`;
}
function checkBox(id: string, label: string, value: boolean) {
  return `<label class="row"><input type="checkbox" id="${id}" ${value ? "checked" : ""}>${label}</label>`;
}
function converter() {
  const enc = page === "encode";
  const canSave = enc
    ? !!window.showDirectoryPicker
    : !!window.showSaveFilePicker;
  const n = enc ? entries.length : parts.length;
  const options = keys.filter((v) => !required || v.id === required);
  if (result)
    return `<div class="panel pad stack"><h2>${icon("CircleCheck", 22)} ${esc(result)}</h2><p>${outputs.length ? (enc ? "Keep every original PNG. Editing it or sending it as a compressed photo can prevent recovery." : "All file hashes verified. Save the ZIP before leaving or locking the vault.") : "Saved to the selected destination."}</p>
 ${enc && outputs.length ? preview(outputs[0]) : ""}
 ${outputs.map((o, i) => `<div class="event"><span class="name">${esc(o.name)}<p>${bytes(o.blob.size)}</p></span>${btn("save:" + i, enc ? "Download PNG" : "Download ZIP", "Download", "primary right")}</div>`).join("")}
 <div>${btn("go:" + page, "Start another", "Plus")}</div></div>`;
  return `<div class="workGrid"><div class="stack">
 <section class="panel">${head(enc ? "Source files" : "Encoded images")}
 <div class="pad">
 <div id="drop">${icon(enc ? "Files" : "Layers", 30)}<b>${enc ? "Drop files or folders here" : "Drop all encoded PNGs or legacy .stgv parts here"}</b>
 <div class="row justify-center flex-wrap">${btn("files", enc ? "Choose files" : "Choose encoded images", "Files")}${enc ? btn("folder", "Choose folder", "FolderOpen") : ""}</div>
 <input hidden multiple type="file" id="files" ${enc ? "" : 'accept=".png,image/png,.stgv,application/octet-stream"'}><input hidden multiple type="file" id="folder" webkitdirectory>
 </div>
 ${enc && !window.showDirectoryPicker ? '<p class="mt-3">The folder picker omits empty folders. Drag folders here to include them where supported.</p>' : ""}
 ${
   n
     ? `<div class="row my-3"><b>${n} ${enc ? (n === 1 ? "entry" : "entries") : n === 1 ? "part" : "parts"} selected</b>${btn("reset", "Clear", "X", "textBtn right")}</div>
 <div class="selection">${(enc
   ? entries.map((e) => e.path + (e.file ? "" : "/"))
   : parts.map((f) => f.name)
 )
   .slice(0, 40)
   .map((name) => `<p>${esc(name)}</p>`)
   .join("")}${n > 40 ? "…" : ""}</div>`
     : ""
 }
 </div></section>
 ${
   enc
     ? `<section class="panel">${head("Cover images")}
 <div class="pad stack"><div id="coverDrop"><div class="row flex-wrap">${btn("images", "Choose images", "Image")}<input type="file" multiple hidden id="images" accept="image/*">
 <span>or drop covers here</span></div>
 <p>PNG, JPEG, WebP, GIF, SVG and other images your browser can open. Animated images use one frame.</p></div><div>
 ${covers.length ? btn("generate", "Use generated covers", undefined, "textBtn") : ""}</div>
 <p>${covers.length ? esc(covers.map((c) => c.file!.name + " (" + c.w + " × " + c.h + (c.resized ? ", resized)" : ")")).join(", ")) + " · Output is always PNG." : "Leave this empty to generate PNGs automatically. Custom covers are used in selection order."}</p>
 <label>Output mode<select id="mode"><option value="multi">Split automatically by capacity</option><option value="single" ${single ? "selected" : ""}>One PNG image</option></select></label>
 ${checkBox("compress", "Compress eligible files when smaller", compress)}
 </div></section>`
     : ""
 }
 </div>
 <div class="panel self-start">${head(enc ? "Encryption" : "Decryption")}<div class="pad stack">
 ${required ? `<p class="mono">Vault ID · ${required}</p>` : ""}
 ${
   options.length
     ? `<label>Vault<select id="vault">${options.map((v) => `<option value="${v.id}" ${v.id === selected ? "selected" : ""}>${esc(v.name)} · ${v.id.slice(0, 8)}</option>`).join("")}</select></label>
 ${locked() ? btn("unlock:" + selected, "Unlock vault", "LockKeyholeOpen") : '<b class="row">' + icon("LockKeyholeOpen") + "Vault unlocked</b>"}
 ${enc && !backed(selected) ? btn("export:" + selected, "Export recovery backup", "Download", "textBtn") : ""}`
     : `<p>${required ? "Import the matching key backup to continue." : "Create a vault or import your backup."}</p>${enc ? btn("new", "New vault", "Plus") : ""}${btn("import", "Import backup", "Import")}`
 }
 <input hidden type="file" id="recovery" accept=".stgvkey,application/json">
 <hr><div id="estimate">${n ? "Reading selection…" : enc ? "Select source files to check capacity." : "Select the entire set to identify its vault."}</div>
 ${canSave ? checkBox("direct", enc ? "Save directly into a new folder" : "Stream ZIP to disk", direct) : ""}
 <button id="convert" data-action="convert" class="btn primary" disabled>${icon(enc ? "FileLock2" : "FileKey2")} ${enc ? "Encrypt & encode" : "Verify & restore"}</button>
 <p>${enc ? "X25519 · AES-256-GCM. Keep every part." : "Restore only trusted files. SHA-256 is checked before final export."}</p></div></div></div>`;
}
async function estimate(token: number) {
  if (!$("#estimate") || !$("#convert")) return;
  let status = "",
    fits = true;
  try {
    if (page === "encode" && entries.length) {
      const { original, total } = await prepare(entries);
      const p = plan(total, covers, single);
      fits = p.fits || compress;
      status = `<p>Source · ${bytes(original)}</p><p>Encrypted · ${bytes(p.total)}${compress ? " before compression" : ""}</p><p>Cover capacity · ${bytes(p.space)}</p><b>${p.fits ? p.parts.length + (p.parts.length === 1 ? " PNG" : " PNGs") + (compress ? " estimated" : "") : compress ? "Capacity checked after compression" : "Insufficient capacity"}</b>`;
      if (!p.fits) {
        const bigger = covers.length === 1 && enlarge(covers[0], p.total);
        status += bigger
          ? btn(
              "enlarge",
              "Resize cover to " + bigger.w + " × " + bigger.h,
              "Image",
            )
          : "<p>Choose a larger image, select more covers with automatic splitting, or use generated covers.</p>";
      }
      if (
        !direct &&
        !compress &&
        p.parts.reduce(
          (v, x) => v + x.cover.w * x.cover.h * (x.cover.file ? 4 : 3),
          0,
        ) >
          500 * 1024 ** 2
      ) {
        fits = false;
        status += " · Use direct saving or a smaller input.";
      }
    } else if (page === "decode" && parts.length) {
      status = "Set complete · " + parts.length + " part(s)";
    } else return;
    if (token !== revision) return;
    $("#estimate").innerHTML = status;
    $<HTMLButtonElement>("#convert").disabled = !fits || locked();
  } catch (e) {
    if (token === revision)
      $("#estimate").textContent =
        e instanceof Error ? e.message : "Invalid selection";
  }
}
function render() {
  if (previewURL) {
    URL.revokeObjectURL(previewURL);
    previewURL = undefined;
  }
  try {
    keys = readVaults();
    if (!keys.some((v) => v.id === selected))
      selected = required || keys[0]?.id || "";
    const body =
      page === "dashboard"
        ? dashboard(keys)
        : page === "settings"
          ? settings()
          : page === "keys" || page === "vaults"
            ? manager()
            : converter();
    root.innerHTML = layout(page, !!session, body);
    document.title = pages[page][0] + " · StegoVault";
    void estimate(++revision);
  } catch {
    root.textContent =
      "Cannot read local vault storage. Check browser storage access and preserve existing backups before troubleshooting.";
  }
}
function modal(title: string, body: string) {
  dialog.innerHTML = `<div class="panelHead"><h2 id="dialogTitle">${title}</h2>${btn("close", "Close", "X", "textBtn")}</div>${body}`;
  dialog.showModal();
}
dialog.addEventListener("close", () => {
  if (!dialog.open) dialog.replaceChildren();
});
function keyDialog(action: string, v?: Vault) {
  const creating = action === "new",
    deleting = action === "delete",
    importing = action === "recover";
  const title = creating
    ? "Create vault"
    : deleting
      ? "Delete local key"
      : importing
        ? "Import backup"
        : "Unlock vault";
  modal(
    title,
    `<form class="pad stack" autocomplete="off">
 ${creating ? '<label>Vault name<input required id="name" maxlength="48" placeholder="Personal"></label>' : `<div><b>${esc(v!.name)}</b><p class="mono">${v!.id}</p></div>`}
 ${
   deleting
     ? `<p>Without a matching encrypted backup and password, you will lose access to these containers.</p><label>Type DELETE to confirm<input id="confirm" required></label>`
     : `<label>Master password<input type="password" autocomplete="${creating ? "new-password" : "current-password"}" id="password" required minlength="12" maxlength="1024"></label>${creating ? '<label>Confirm password<input type="password" autocomplete="new-password" id="confirm" required></label><p>Use at least 12 characters. There is no password reset. Export a backup after creation.</p>' : ""}`
 }
 <div id="warning" role="alert"></div><button class="btn ${deleting ? "danger" : "primary"}">${title}</button></form>`,
  );
  const form = $<HTMLFormElement>("dialog form");
  form.onsubmit = (e) => {
    e.preventDefault();
    const submit = $<HTMLButtonElement>("dialog form button");
    if (submit.disabled) return;
    submit.disabled = true;
    async function complete() {
      if (deleting) {
        check(
          $<HTMLInputElement>("#confirm").value === "DELETE",
          "Type DELETE exactly.",
        );
        remove(v!.id);
        if (session?.id === v!.id) lock();
        notify("Local key removed.");
      } else {
        const input = $<HTMLInputElement>("#password");
        const password = input.value;
        if (creating)
          check(
            password === $<HTMLInputElement>("#confirm").value,
            "Passwords do not match.",
          );
        input.value = "";
        if (creating) $<HTMLInputElement>("#confirm").value = "";
        const vault =
          v ||
          (await createVault(
            $<HTMLInputElement>("#name").value.trim(),
            password,
          ));
        const active = await unlock(vault, password);
        if (!dialog.open || !form.isConnected) return;
        if (creating || importing) store(vault);
        if (importing) mark(vault.id);
        session = active;
        expiry = 0;
        touch();
        selected = required || vault.id;
        notify(
          creating
            ? "Vault created. Save an encrypted backup."
            : importing
              ? "Backup verified and imported."
              : "Vault unlocked.",
        );
      }
      dialog.close();
      render();
    }
    void complete()
      .catch(error)
      .finally(() => (submit.disabled = false));
  };
}
async function convert() {
  check(
    session && session.id === selected && !controller,
    "Unlock the selected vault.",
  );
  const enc = page === "encode";
  controller = new AbortController();
  const signal = controller.signal;
  modal(
    enc ? "Creating PNG images" : "Restoring files",
    `<div class="pad stack"><b id="stage">Preparing local files…</b><progress id="progress"></progress>${btn("cancel", "Cancel", "X")}</div>`,
  );
  try {
    const job = enc
      ? {
          op: "encode" as const,
          session,
          options: { entries, covers, single, compress },
        }
      : { op: "decode" as const, session, files: parts };
    const done = await run(job, direct, signal, (label, n, total) => {
      if (signal.aborted) return;
      $("#stage").textContent =
        label + " · " + Math.floor((n / total) * 100) + "%";
      const bar = $<HTMLProgressElement>("#progress");
      bar.max = total;
      bar.value = n;
    });
    signal.throwIfAborted();
    outputs = done.outputs;
    result = enc
      ? done.count +
        (done.count === 1 ? " PNG image created" : " PNG images created")
      : done.count + " entries verified";
    try {
      record({
        op: job.op,
        time: Date.now(),
        bytes: done.total,
        parts: enc ? done.count : parts.length,
      });
    } catch {
      notify("Could not update local history.");
    }
    entries = [];
    parts = [];
    covers = [];
    touch();
  } finally {
    controller = undefined;
    dialog.close();
    render();
  }
}
dialog.addEventListener("cancel", (e) => {
  if (controller) {
    e.preventDefault();
    controller.abort();
  }
});
async function action(value: string) {
  const [a, id] = value.split(":");
  const v = keys.find((k) => k.id === id);
  switch (a) {
    case "menu":
      root.classList.toggle("expanded");
      return;
    case "go":
      root.classList.remove("expanded");
      return go(id as Page);
    case "lock":
      return lock();
    case "use":
      go("encode");
      selected = id;
      break;
    case "new":
    case "unlock":
    case "delete":
      return keyDialog(a, v);
    case "close":
      dialog.close();
      return;
    case "clear":
      if (confirm("Clear conversion history and the container count?"))
        clearHistory();
      break;
    case "export":
      check(v);
      download({
        name: v.id + ".stgvkey",
        blob: new Blob([JSON.stringify(v)], {
          type: "application/octet-stream",
        }),
      });
      mark(v.id);
      notify("Backup download requested. Confirm the file is saved.");
      break;
    case "import":
      $("#recovery").click();
      return;
    case "images":
    case "files":
      $("#" + a).click();
      return;
    case "folder":
      if (!window.showDirectoryPicker) {
        $("#folder").click();
        return;
      }
      {
        const token = ++revision;
        const add = await walk(
          await window.showDirectoryPicker({ mode: "read" }),
        );
        if (token !== revision) return;
        entries.push(...add);
      }
      break;
    case "enlarge": {
      const current = revision;
      const { total } = await prepare(entries);
      if (current !== revision || covers.length !== 1) return;
      const bigger = enlarge(covers[0], plan(total, covers, single).total);
      check(bigger, "Choose more covers or a larger image.");
      covers = [bigger];
      break;
    }
    case "generate":
      covers = [];
      break;
    case "reset":
      entries = [];
      parts = [];
      required = "";
      break;
    case "convert":
      return convert();
    case "cancel":
      controller?.abort();
      return;
    case "save":
      download(outputs[Number(id)]);
      return;
    default:
      return;
  }
  render();
}
document.addEventListener("click", (e) => {
  const button = (e.target as Element).closest<HTMLButtonElement>(
    "button[data-action]",
  );
  if (button) void action(button.dataset.action!).catch(error);
});
async function receive(files: File[], id: string) {
  if (!files.length) return;
  const token = ++revision;
  if (id === "recovery") {
    check(
      files.length === 1 && files[0].size <= 4096,
      "Choose one valid key backup.",
    );
    const v = parseBackup(await files[0].text());
    if (token === revision) keyDialog("recover", v);
    return;
  }
  if (page === "decode") {
    parts = [];
    required = "";
    try {
      const details = await inspect(files);
      if (token !== revision) return;
      parts = files;
      required = selected = details.id;
      direct = !!window.showSaveFilePicker && details.size > 64 * 1024 ** 2;
    } finally {
      if (token === revision) render();
    }
    return;
  }
  if (id === "images") {
    check(files.length <= 512, "Choose up to 512 cover images.");
    const next: Cover[] = [];
    $<HTMLButtonElement>("#convert").disabled = true;
    try {
      for (const file of files) {
        if (token !== revision) return;
        $("#estimate").textContent =
          "Reading cover " + (next.length + 1) + " of " + files.length + "…";
        next.push(await inspectCover(file));
      }
      if (token === revision) covers = next;
    } finally {
      if (token === revision) render();
    }
    return;
  } else {
    check(entries.length + files.length <= 10000, "Too many entries.");
    entries.push(
      ...files.map((file) => ({
        file,
        path: file.webkitRelativePath || file.name,
      })),
    );
  }
  render();
}
root.addEventListener("change", (e) => {
  const el = e.target as HTMLInputElement;
  if (el.type === "file") {
    const list = Array.from(el.files || []);
    el.value = "";
    void receive(list, el.id).catch(error);
    return;
  }
  try {
    switch (el.id) {
      case "vault":
        selected = el.value;
        break;
      case "mode":
        single = el.value === "single";
        break;
      case "compress":
        compress = el.checked;
        break;
      case "direct":
        direct = el.checked;
        break;
      case "minutes":
        localStorage.setItem("sv1:minutes", el.value);
        touch();
        break;
      case "history":
        el.checked
          ? localStorage.removeItem("sv1:private")
          : localStorage.setItem("sv1:private", "1");
        break;
      default:
        return;
    }
    render();
  } catch (e) {
    error(e);
  }
});
document.addEventListener("dragover", (e) => {
  e.preventDefault();
  (e.target as Element).closest("#drop, #coverDrop")?.classList.add("over");
});
document.addEventListener("dragleave", () =>
  document
    .querySelectorAll(".over")
    .forEach((el) => el.classList.remove("over")),
);
document.addEventListener("drop", (e) => {
  e.preventDefault();
  const zone = (e.target as Element).closest("#drop, #coverDrop");
  if (!zone || !e.dataTransfer || dialog.open) return;
  zone.classList.remove("over");
  if (zone.id === "coverDrop") {
    void receive(Array.from(e.dataTransfer.files), "images").catch(error);
    return;
  }
  const files = Array.from(e.dataTransfer.files);
  const token = revision;
  if (page === "decode") void receive(files, "files").catch(error);
  else
    void dropped(e.dataTransfer.items)
      .then((items) => {
        if (token !== revision) return;
        if (!items.length) return receive(files, "files");
        entries.push(...items);
        render();
      })
      .catch(error);
});
if (!globalThis.crypto?.subtle)
  root.textContent =
    "Open StegoVault on HTTPS or localhost to access Web Crypto.";
else render();
