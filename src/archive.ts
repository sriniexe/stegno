import { sha256 } from "@noble/hashes/sha2.js";
import { zlibSync, Zip, ZipPassThrough } from "fflate";
import { check, join, utf, hex, type Bytes } from "./keys.ts";
import { read, u32 } from "./png.ts";
export const BLOCK = 256 * 1024;
export const LIMIT = 512 * 1024 ** 2;
export const MAX_ENTRIES = 10000;
export type Entry = { path: string; file?: File };
type Meta = {
  path: string;
  dir: boolean;
  size: number;
  time: number;
  stored: number;
};
type Prepared = {
  meta: Meta;
  header: Bytes;
  file?: File;
  packed?: Bytes;
  digest?: Bytes;
};
export type Sink = (b: Bytes) => Promise<void>;
export type Progress = (stage: string, done: number, total: number) => void;
// Validate before encoding and again on authenticated input. Track implicit parent folders too.
export function pathGuard() {
  const seen = new Map<
    string,
    { path: string; dir: boolean; explicit: boolean }
  >();
  return (path: string, dir: boolean) => {
    check(
      typeof path === "string" &&
        path.length <= 1024 &&
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(utf(path)) ===
          path,
      "Invalid path",
    );
    const parts = path.split("/");
    check(parts.length <= 64, "Folder nesting exceeds 64 levels");
    let full = "";
    for (const [i, p] of parts.entries()) {
      check(
        p &&
          utf(p).length <= 255 &&
          !/[<>:"\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(p) &&
          !/[ .]$/.test(p) &&
          !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(p),
        "Unsafe or unsupported file path",
      );
      full += (i ? "/" : "") + p;
      const explicit = i === parts.length - 1,
        isDir = !explicit || dir,
        key = full.normalize("NFC").toUpperCase();
      const prev = seen.get(key);
      check(
        !prev ||
          (prev.path === full &&
            prev.dir &&
            isDir &&
            !(explicit && prev.explicit)),
        "Duplicate or conflicting path. Choose distinct names.",
      );
      seen.set(key, {
        path: full,
        dir: isDir,
        explicit: explicit || !!prev?.explicit,
      });
      check(seen.size <= 50000, "Too many directories");
    }
  };
}
export async function prepare(
  entries: Entry[],
  compress = false,
  progress: Progress = () => {},
) {
  check(
    entries.length > 0 && entries.length <= MAX_ENTRIES,
    "Select 1–10,000 entries.",
  );
  const guard = pathGuard();
  let original = 0,
    total = 0,
    budget = 16 * 1024 ** 2;
  const items: Prepared[] = [];
  for (const { file, path } of entries) {
    guard(path, !file);
    const size = file?.size ?? 0;
    original += size;
    check(original <= LIMIT, "Selection exceeds the 512 MiB limit.");
    const meta = {
      path,
      dir: !file,
      size,
      time: file?.lastModified ?? 0,
      stored: size,
    };
    let packed: Bytes | undefined, digest: Bytes | undefined;
    if (compress && file && size > 0 && size <= 4 * 1024 ** 2 && budget > 0) {
      progress("Checking compression", items.length, entries.length);
      const raw = new Uint8Array(await file.arrayBuffer());
      try {
        const z = new Uint8Array(zlibSync(raw, { level: 4 }));
        if (z.length + 8 < size && z.length <= budget) {
          packed = z;
          budget -= z.length;
          meta.stored = z.length;
          digest = new Uint8Array(sha256(raw));
        }
      } finally {
        raw.fill(0);
      }
    }
    const json = utf(JSON.stringify(meta));
    check(json.length <= 8192);
    const header = join(u32(json.length), json);
    items.push({ meta, file, packed, digest, header });
    total += header.length + meta.stored + (file ? 32 : 0);
  }
  return { items, original, total };
}
export async function* archive(items: Prepared[]) {
  for (const { file, packed, header, digest } of items) {
    yield header;
    if (!file) continue;
    if (packed && digest) {
      yield packed;
      yield digest;
      continue;
    }
    const hash = sha256.create();
    for (let i = 0; i < file.size; i += BLOCK) {
      const b = new Uint8Array(await file.slice(i, i + BLOCK).arrayBuffer());
      check(b.length === Math.min(BLOCK, file.size - i), "Source file changed");
      hash.update(b);
      yield b;
    }
    yield new Uint8Array(hash.digest());
  }
}
export class Reader {
  private current: Bytes = new Uint8Array();
  private pos = 0;
  private stream: AsyncIterator<Bytes>;
  left: number;
  constructor(source: AsyncIterable<Bytes>, size: number) {
    this.stream = source[Symbol.asyncIterator]();
    this.left = size;
  }
  async take(n: number) {
    check(n >= 0 && n <= this.left, "Truncated record");
    const out = new Uint8Array(n);
    for (let i = 0; i < n;) {
      if (this.pos === this.current.length) {
        this.current.fill(0);
        const result = await this.stream.next();
        check(!result.done, "Incomplete stream");
        this.current = result.value;
        this.pos = 0;
      }
      const len = Math.min(n - i, this.current.length - this.pos);
      out.set(this.current.subarray(this.pos, this.pos + len), i);
      this.pos += len;
      i += len;
    }
    this.left -= n;
    if (!this.left) {
      check(this.pos === this.current.length);
      this.current.fill(0);
    }
    return out;
  }
}
async function inflate(bytes: Bytes, size: number) {
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"))
    .getReader();
  const raw = new Uint8Array(size);
  let n = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      check(n + value.length <= size, "Invalid compressed size");
      raw.set(value, n);
      n += value.length;
    }
    check(n === size);
    return raw;
  } finally {
    await reader.cancel();
  }
}
export async function restore(reader: Reader, write: Sink) {
  const guard = pathGuard();
  let count = 0,
    total = 0;
  const queue: Bytes[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    queue.push(new Uint8Array(chunk));
  });
  async function flush() {
    for (const part of queue) {
      await write(part);
    }
    queue.length = 0;
  }
  while (reader.left) {
    check(++count <= MAX_ENTRIES);
    const len = read(await reader.take(4));
    check(len > 0 && len <= 8192);
    const meta: Meta = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await reader.take(len)),
    );
    const { path, dir, size, time, stored } = meta;
    check(
      typeof dir === "boolean" &&
        Number.isSafeInteger(size) &&
        size >= 0 &&
        Number.isSafeInteger(time) &&
        Number.isSafeInteger(stored) &&
        stored >= 0 &&
        stored <= size,
    );
    check((!dir || size === 0) && (stored === size || size <= 4 * 1024 ** 2));
    guard(path, dir);
    total += size;
    check(total <= LIMIT, "Restored size exceeds limit");
    const entry = new ZipPassThrough(path + (dir ? "/" : ""));
    entry.mtime = new Date(
      Math.max(315619200000, Math.min(4291747200000, time)),
    );
    if (dir) entry.attrs = 16;
    zip.add(entry);
    const hash = sha256.create();
    if (!dir) {
      for (let offset = 0; offset < stored;) {
        const n = stored < size ? stored : Math.min(BLOCK, stored - offset);
        const data = await reader.take(n);
        const plain = stored < size ? await inflate(data, size) : data;
        hash.update(plain);
        entry.push(plain, false);
        await flush();
        plain.fill(0);
        offset += n;
      }
      check(
        (stored > 0 || size === 0) &&
          hex(hash.digest()) === hex(await reader.take(32)),
        "SHA-256 verification failed.",
      );
    }
    entry.push(new Uint8Array(), true);
    await flush();
  }
  check(count > 0);
  zip.end();
  await flush();
  return { count, total };
}
