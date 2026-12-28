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
  fitCover,
  chunk,
  PNG_START,
  EXT_BLOCK,
  extensionData,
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
export function plan(size: number, input?: Cover) {
  const total = encryptedSize(size);
  const cover = fitCover(input ?? { w: 64, h: 64 }, total);
  const pixelBytes = Math.min(total, codec.capacity(cover));
  return { total, cover, pixelBytes, extension: total - pixelBytes };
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
  cover?: Cover;
  compress: boolean;
};
export async function encode(
  options: EncodeOptions,
  session: Session,
  save: (name: string, image: Blob) => Promise<void>,
  progress: Progress,
) {
  const { items, total, original } = await prepare(
    options.entries,
    options.compress,
    progress,
  );
  const layout = plan(total, options.cover);
  const set = random(16);
  const base = join(prefix, hexToBytes(session.id), set, random(8));
  if (layout.extension) base[7] = 1;
  const metadata = parameters(base, 0, 1, total, 0, layout.total);
  const aad = binding([metadata]);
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
  const { cover, pixelBytes } = layout;
  progress("Encrypting", 0, layout.total);
  const payload = await ciphertext.take(pixelBytes);
  const png = await codec.embed(cover, payload, (f) =>
    progress(
      "Embedding " + cover.w + " × " + cover.h + " PNG",
      Math.floor(pixelBytes * f),
      layout.total,
    ),
  );
  // Preserve the normal PNG signature and IEND. Hash every byte except the
  // stGV chunk itself, including all encrypted extension chunks and CRCs.
  const header = join(metadata, wrap);
  const body = png.subarray(PNG_START, -12),
    end = png.subarray(-12);
  const hash = sha256.create().update(header).update(png.subarray(0, -12));
  const extras: Blob[] = [];
  while (ciphertext.left) {
    const block = chunk(
      "stGD",
      await ciphertext.take(Math.min(EXT_BLOCK, ciphertext.left)),
    );
    hash.update(block);
    extras.push(new Blob([block]));
    progress("Extending PNG", layout.total - ciphertext.left, layout.total);
  }
  const envelope = chunk("stGV", join(header, hash.update(end).digest()));
  const output = new Blob(
    [png.subarray(0, PNG_START), envelope, body, ...extras, end],
    { type: "image/png" },
  );
  await save(hex(set) + ".png", output);
  return {
    count: 1,
    total: original,
    dimensions: cover.w + " × " + cover.h + " px",
  };
}

// For large images, identify the end of IDAT without buffering the
// extension. The IHDR size determines exactly how many bytes fit in RGB.
async function* extractExtended(body: Blob, n: number) {
  const head = new Uint8Array(await body.slice(0, 41).arrayBuffer());
  const pixelBytes = Math.floor((read(head, 16) * read(head, 20) * 3) / 8);
  const start = 45 + read(head, 33);
  let remaining = n - pixelBytes;
  check(
    remaining > 0 &&
      start + 12 <= MAX_IMAGE &&
      start + 12 + remaining + 12 * Math.ceil(remaining / EXT_BLOCK) ===
        body.size,
    "Invalid extended PNG size.",
  );
  const bare = new Blob([body.slice(0, start), body.slice(-12)]);
  yield await codec.extract(
    new Uint8Array(await bare.arrayBuffer()),
    pixelBytes,
  );
  let offset = start;
  while (remaining) {
    const size = Math.min(remaining, EXT_BLOCK);
    const block = new Uint8Array(
      await body.slice(offset, offset + size + 12).arrayBuffer(),
    );
    yield extensionData(block, size);
    remaining -= size;
    offset += size + 12;
  }
}
export async function inspect(files: File[]) {
  check(
    files.length >= 1 && files.length <= MAX_PARTS,
    "Select 1–512 container parts.",
  );
  const parts = await Promise.all(
    files.map(async (file) => {
      check(
        file.size > HEADER + 57 && file.size <= 768 * 1024 ** 2,
        "Invalid part size",
      );
      const { h, png } = await readPart(file);
      check(
        prefix.subarray(0, 7).every((v, i) => v === h[i]) &&
          (h[7] === 0 || (h[7] === 1 && files.length === 1)),
        "Unsupported container, codec or version.",
      );
      if (!h[7]) check(png.size <= MAX_IMAGE);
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
    check(
      n > 0 && (h[7] === 1 || n <= 12 * 1024 ** 2) && read(h, 60) === offset,
    );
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
      const hash = sha256.create().update(h.subarray(0, 148));
      const reader = body.stream().getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          hash.update(value);
        }
      } finally {
        reader.releaseLock();
      }
      check(
        hex(hash.digest()) === hex(h.subarray(148)),
        "Corrupted part " + (index + 1),
      );
      if (h[7] === 1) yield* extractExtended(body, n);
      else
        yield await codec.extract(new Uint8Array(await body.arrayBuffer()), n);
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
