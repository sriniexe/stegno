import { check } from "./keys.ts";
import { MAX_ENTRIES, type Entry } from "./archive.ts";
import type { Job, Message } from "./worker.ts";
declare global {
  interface Window {
    showDirectoryPicker?: (opts?: {
      mode: "readwrite" | "read";
    }) => Promise<FileSystemDirectoryHandle>;
    showSaveFilePicker?: (opts: {
      suggestedName: string;
    }) => Promise<FileSystemFileHandle>;
  }
  interface FileSystemDirectoryHandle {
    values(): AsyncIterableIterator<FileSystemHandle>;
  }
}
export async function walk(handle: FileSystemDirectoryHandle) {
  const entries: Entry[] = [];
  async function visit(item: FileSystemHandle, parent: string, depth: number) {
    check(
      depth <= 64 && entries.length < MAX_ENTRIES,
      "Folder exceeds the entry or depth limit.",
    );
    const path = parent + item.name;
    if (item.kind === "file")
      entries.push({
        path,
        file: await (item as FileSystemFileHandle).getFile(),
      });
    else {
      entries.push({ path });
      for await (const child of (item as FileSystemDirectoryHandle).values())
        await visit(child, path + "/", depth + 1);
    }
  }
  await visit(handle, "", 1);
  return entries;
}
export async function dropped(items: DataTransferItemList) {
  const roots = Array.from(items)
    .map((i) => i.webkitGetAsEntry?.())
    .filter((x) => !!x);
  const entries: Entry[] = [];
  async function visit(e: FileSystemEntry, parent: string, depth: number) {
    check(
      depth <= 64 && entries.length < MAX_ENTRIES,
      "Folder exceeds the entry or depth limit.",
    );
    const path = parent + e.name;
    if (e.isFile)
      entries.push({
        path,
        file: await new Promise<File>((ok, no) =>
          (e as FileSystemFileEntry).file(ok, no),
        ),
      });
    else {
      entries.push({ path });
      const r = (e as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, no) =>
          r.readEntries(ok, no),
        );
        if (!batch.length) break;
        for (const child of batch) await visit(child, path + "/", depth + 1);
      }
    }
  }
  for (const root of roots) await visit(root, "", 1);
  return entries;
}
export type Output = { name: string; blob: Blob };
export function download({ name, blob }: Output) {
  const a = document.createElement("a");
  a.download = name;
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export function run(
  job: Job,
  stream: boolean,
  signal: AbortSignal,
  progress: (label: string, done: number, total: number) => void,
) {
  return new Promise<{ count: number; total: number; outputs: Output[] }>(
    (resolve, reject) => {
      let running = true,
        worker: Worker | undefined,
        writer: FileSystemWritableFileStream | undefined,
        dir: FileSystemDirectoryHandle | undefined;
      const outputs: Output[] = [],
        chunks: Blob[] = [];
      let buffered = 0;
      let parent: FileSystemDirectoryHandle | undefined;
      const created = new Map<string, FileSystemFileHandle>();
      async function cleanup() {
        if (!dir || !parent) return;
        for (const [name, handle] of created) {
          try {
            const current = await dir.getFileHandle(name);
            if (await current.isSameEntry(handle)) await dir.removeEntry(name);
          } catch {}
        }
        // Never recursively remove a user directory, even following a failed export.
        try {
          const current = await parent.getDirectoryHandle(dir.name);
          if (await current.isSameEntry(dir))
            await parent.removeEntry(dir.name);
        } catch {}
      }
      const stop = async (e: unknown) => {
        if (!running) return;
        running = false;
        worker?.terminate();
        try {
          await writer?.abort();
        } catch {}
        await cleanup();
        chunks.length = 0;
        outputs.length = 0;
        reject(e);
      };
      signal.addEventListener(
        "abort",
        () => void stop(new Error("Conversion cancelled.")),
        { once: true },
      );
      async function start() {
        if (stream && job.op === "encode") {
          parent = await window.showDirectoryPicker!({ mode: "readwrite" });
          signal.throwIfAborted();
          dir = await parent.getDirectoryHandle(
            "StegoVault-" + crypto.randomUUID(),
            { create: true },
          );
        } else if (stream) {
          const handle = await window.showSaveFilePicker!({
            suggestedName: "restored.zip",
          });
          signal.throwIfAborted();
          writer = await handle.createWritable();
        }
        if (!running) {
          await writer?.abort();
          await cleanup();
          return;
        }
        worker = new Worker("/worker.js", { type: "module" });
        worker.onerror = () =>
          void stop(new Error("Conversion worker failed. Try smaller inputs."));
        worker.onmessageerror = () =>
          void stop(new Error("Browser cannot transfer the local key."));
        worker.onmessage = ({ data }: MessageEvent<Message>) =>
          void receive(data).catch(stop);
        worker.postMessage(job);
      }
      async function receive(m: Message) {
        if (!running) return;
        if (m.type === "error") throw Error(m.msg);
        if (m.type === "progress") return progress(m.label, m.done, m.total);
        if (m.type === "chunk") {
          if (dir) {
            const h = await dir.getFileHandle(m.name, { create: true });
            created.set(m.name, h);
            if (!running) {
              await cleanup();
              return;
            }
            signal.throwIfAborted();
            writer = await h.createWritable();
            if (!running) {
              await writer.abort();
              await cleanup();
              return;
            }
            await writer.write(m.data);
            await writer.close();
            writer = undefined;
          } else if (writer) await writer.write(m.data);
          else {
            buffered += m.data.length;
            check(
              buffered <= 512 * 1024 ** 2,
              "Download buffer full. Use direct saving or smaller files.",
            );
            const blob = new Blob([m.data], {
              type:
                job.op === "encode" ? "image/png" : "application/octet-stream",
            });
            if (job.op === "encode") outputs.push({ name: m.name, blob });
            else chunks.push(blob);
          }
          worker?.postMessage("ack");
          return;
        }
        if (writer) await writer.close();
        if (!running) return;
        if (chunks.length)
          outputs.push({
            name: "restored.zip",
            blob: new Blob(chunks, { type: "application/zip" }),
          });
        running = false;
        worker?.terminate();
        resolve({ count: m.count, total: m.total, outputs });
      }
      void start().catch(stop);
    },
  );
}
