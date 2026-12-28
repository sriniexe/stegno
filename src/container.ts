import { sha256 } from "@noble/hashes/sha2.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import {
  suite,
  check,
  random,
  utf,
  hex,
  join,
  type Session,
  type Bytes,
} from "./keys.ts";
import {
  rgbLsb as codec,
  u32,
  read,
  MAX_IMAGE,
  HEADER,
  withHeader,
  readPart,
  type Cover,
} from "./png.ts";
import {
  BLOCK,
  LIMIT,
  Reader,
  prepare,
  archive,
  restore,
  type Progress,
  type Sink,
  type Entry,
} from "./archive.ts";
const prefix = join(utf("STGV"), Uint8Array.of(1, codec.id, 1, 0));
const info = utf("StegoVault v1 content key");

const MAX_PARTS = 512;
const encryptedSize = (n: number) => n + 16 * Math.ceil(n / BLOCK);
function generated(n: number): Cover {
  const w = Math.max(64, Math.ceil(Math.sqrt((n * 8) / 3)));
  return { w, h: Math.max(64, Math.ceil((n * 8) / 3 / w)) };
}
export function plan(size: number, covers: Cover[], single: boolean) {
  const total = encryptedSize(size);
  const parts: { cover: Cover; n: number; offset: number }[] = [];
  let offset = 0,
    space = 0;
  const available = covers.length
    ? covers
    : single
      ? [generated(Math.min(total, 6 * 1024 ** 2))]
      : Array.from({ length: Math.ceil(total / 1572864) }, (_, i) =>
          generated(Math.min(1572864, total - i * 1572864)),
        );
  for (const cover of available) {
    if (offset === total || (single && parts.length)) break;
    const cap = codec.capacity(cover);
    const n = Math.min(total - offset, cap);
    check(
      n > 0 && parts.length < MAX_PARTS,
      "Cover or part count out of range",
    );
    parts.push({ cover, n, offset });
    offset += n;
    space += cap;
  }
  return { total, space, parts, fits: offset === total };
}
function parameters(
  base: Bytes,
  i: number,
  count: number,
  size: number,
  offset: number,
  n: number,
) {
  return join(base, u32(i), u32(count), u32(size), u32(offset), u32(n));
}
function binding(headers: Bytes[]) {
  const hash = sha256.create();
  for (const h of headers) hash.update(h.subarray(0, 68));
  return new Uint8Array(hash.digest());
}
function gcm(base: Bytes, aad: Bytes, i: number) {
  return {
    name: "AES-GCM",
    iv: join(base.subarray(40, 48), u32(i)),
    additionalData: join(aad, u32(i)),
  };
}
async function contentKey(raw: Bytes) {
  try {
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
  } finally {
    raw.fill(0);
  }
}
export type EncodeOptions = {
  entries: Entry[];
  covers: Cover[];
  single: boolean;
  compress: boolean;
};
export async function encode(
  options: EncodeOptions,
  session: Session,
  save: (name: string, part: Bytes) => Promise<void>,
  progress: Progress,
) {
  const { items, total, original } = await prepare(
    options.entries,
    options.compress,
    progress,
  );
  const layout = plan(total, options.covers, options.single);
  check(
    layout.fits,
    "Insufficient capacity. Add larger covers or enable automatic splitting.",
  );
  const { parts } = layout;
  const set = random(16);
  const base = join(prefix, hexToBytes(session.id), set, random(8));
  const headers = parts.map(({ offset, n }, i) =>
    parameters(base, i, parts.length, total, offset, n),
  );
  const aad = binding(headers);
  const raw = random(32);
  const { enc, ct } = await suite.seal(
    { recipientPublicKey: session.pair.publicKey, info },
    raw,
    aad,
  );
  const key = await contentKey(raw);
  const wrap = join(new Uint8Array(enc), new Uint8Array(ct));
  const source = new Reader(archive(items), total);
  async function* seal() {
    for (let i = 0; source.left; i++) {
      const plain = await source.take(Math.min(BLOCK, source.left));
      try {
        yield new Uint8Array(
          await crypto.subtle.encrypt(gcm(base, aad, i), key, plain),
        );
      } finally {
        plain.fill(0);
      }
    }
  }
  const ciphertext = new Reader(seal(), layout.total);
  for (const [i, { cover, n, offset }] of parts.entries()) {
    progress("Encrypting", offset, layout.total);
    const payload = await ciphertext.take(n);
    progress(
      "Embedding PNG " + (i + 1) + " of " + parts.length,
      offset,
      layout.total,
    );
    const png = await codec.embed(cover, payload);
    const header = join(headers[i], wrap);
    const digest = sha256.create().update(header).update(png).digest();
    await save(
      hex(set) + "-" + String(i + 1).padStart(3, "0") + ".png",
      withHeader(png, join(header, digest)),
    );
    progress("Encoded", offset + n, layout.total);
  }
  return { count: parts.length, total: original };
}
export async function inspect(files: File[]) {
  check(
    files.length >= 1 && files.length <= MAX_PARTS,
    "Select 1–512 container parts.",
  );
  const parts = await Promise.all(
    files.map(async (file) => {
      check(
        file.size > HEADER + 57 && file.size <= MAX_IMAGE + HEADER + 12,
        "Invalid part size",
      );
      const { h, png } = await readPart(file);
      check(
        prefix.every((v, i) => v === h[i]),
        "Unsupported container, codec or version.",
      );
      return { png, h, index: read(h, 48), n: read(h, 64) };
    }),
  );
  parts.sort((a, b) => a.index - b.index);
  const first = parts[0].h,
    size = read(first, 56);
  check(size > 0 && size <= LIMIT + 84 * 1024 ** 2);
  let offset = 0;
  for (const [i, { h, index, n }] of parts.entries()) {
    check(
      read(h, 52) === files.length && index === i,
      "Missing or duplicate parts. Select the entire set.",
    );
    check(
      hex(h.subarray(0, 48)) === hex(first.subarray(0, 48)) &&
        hex(h.subarray(68, 148)) === hex(first.subarray(68, 148)) &&
        read(h, 56) === size,
      "Mixed container sets.",
    );
    check(n > 0 && n <= 6 * 1024 ** 2 && read(h, 60) === offset);
    offset += n;
  }
  check(offset === encryptedSize(size));
  return { id: hex(first.subarray(8, 24)), parts, size, first };
}
export async function decode(
  files: File[],
  session: Session,
  write: Sink,
  progress: Progress,
) {
  const { id, parts, size, first } = await inspect(files);
  check(session.id === id, "Incorrect vault for this set.");
  const aad = binding(parts.map((p) => p.h));
  const raw = await suite.open(
    { recipientKey: session.pair, enc: first.slice(68, 100), info },
    first.slice(100, 148),
    aad,
  );
  const key = await contentKey(new Uint8Array(raw));
  async function* extract() {
    for (const { h, png: body, n, index } of parts) {
      progress(
        "Reading PNG " + (index + 1) + " of " + parts.length,
        read(h, 60),
        encryptedSize(size),
      );
      const png = new Uint8Array(await body.arrayBuffer());
      const digest = sha256
        .create()
        .update(h.subarray(0, 148))
        .update(png)
        .digest();
      check(
        hex(digest) === hex(h.subarray(148)),
        "Corrupted part " + (index + 1),
      );
      yield await codec.extract(png, n);
    }
  }
  const cipher = new Reader(extract(), encryptedSize(size));
  async function* open() {
    for (let i = 0; cipher.left; i++) {
      const b = await cipher.take(Math.min(BLOCK + 16, cipher.left));
      const plain = new Uint8Array(
        await crypto.subtle.decrypt(gcm(first, aad, i), key, b),
      );
      progress(
        "Verifying files",
        encryptedSize(size) - cipher.left,
        encryptedSize(size),
      );
      yield plain;
    }
  }
  return restore(new Reader(open(), size), write);
}
