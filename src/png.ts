import { Zlib } from "fflate";
import { check, join, utf, type Bytes } from "./keys.ts";
const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
export const MAX_IMAGE = 132 * 1024 ** 2;
export const MAX_PIXELS = 32 * 1024 ** 2;
export type Cover = { w: number; h: number; file?: File; resized?: boolean };
export function u32(n: number) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}
export function read(b: Bytes, i = 0) {
  return new DataView(b.buffer, b.byteOffset, b.length).getUint32(i);
}
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let j = 0; j < 8; j++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc(b: Bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = (c >>> 8) ^ crcTable[(c ^ b[i]) & 255];
  return (c ^ 0xffffffff) >>> 0;
}
export function chunk(name: string, data: Bytes) {
  const b = join(utf(name), data);
  return join(u32(data.length), b, u32(crc(b)));
}
function dimensions(b: Bytes) {
  check(
    b.length >= 33 &&
      signature.every((v, i) => v === b[i]) &&
      read(b, 8) === 13 &&
      read(b, 12) === 0x49484452 &&
      read(b, 29) === crc(b.subarray(12, 29)),
    "Expected a valid PNG image.",
  );
  const w = read(b, 16),
    h = read(b, 20);
  check(
    w && h && w <= 16384 && h <= 16384 && w * h <= MAX_PIXELS && w * h >= 3,
    "Cover must be 3–33,554,432 pixels, up to 16,384 per side.",
  );
  return { w, h };
}
// PNG private ancillary chunk. Keeping it immediately after IHDR lets the
// picker identify a whole set without loading all of the compressed pixels.
export const HEADER = 180;
export const PNG_START = 33;
export const EXT_BLOCK = 1024 ** 2;
export function extensionData(b: Bytes, n: number) {
  check(
    b.length === n + 12 &&
      read(b) === n &&
      read(b, 4) === 0x73744744 &&
      read(b, 8 + n) === crc(b.subarray(4, 8 + n)),
    "Invalid PNG extension.",
  );
  return b.subarray(8, 8 + n);
}
const CHUNK_SIZE = HEADER + 12;
export function withHeader(png: Bytes, header: Bytes) {
  check(header.length === HEADER);
  return join(
    png.subarray(0, PNG_START),
    chunk("stGV", header),
    png.subarray(PNG_START),
  );
}
export async function readPart(file: File) {
  const b = new Uint8Array(
    await file.slice(0, PNG_START + CHUNK_SIZE).arrayBuffer(),
  );
  const image = signature.every((v, i) => v === b[i]);
  if (!image) return { h: b.slice(0, HEADER), png: file.slice(HEADER) };
  dimensions(b);
  check(
    read(b, 33) === HEADER && read(b, 37) === 0x73744756,
    "Choose an original StegoVault PNG. This image has no recovery metadata.",
  );
  check(
    read(b, 41 + HEADER) === crc(b.subarray(37, 41 + HEADER)),
    "Damaged StegoVault PNG header.",
  );
  return {
    h: b.slice(41, 41 + HEADER),
    png: new Blob([
      file.slice(0, PNG_START),
      file.slice(PNG_START + CHUNK_SIZE),
    ]),
  };
}

// Shrink oversized sources proportionally and give tiny icons enough pixels
// for at least one byte. The encoder fits the output separately after compression.
export function coverSize(width: number, height: number) {
  check(
    width > 0 && height > 0 && width * height <= 100_000_000,
    "Choose an image up to 100 megapixels.",
  );
  const scale = Math.min(
    1,
    16384 / Math.max(width, height),
    Math.sqrt(4096 ** 2 / (width * height)),
  );
  const w = Math.max(1, Math.floor(width * scale)),
    h = Math.max(1, Math.floor(height * scale));
  return w * h < 3 ? { w: w * 2, h: h * 2 } : { w, h };
}
// Round up to fit the last partial byte. If either browser-safe bound
// is reached the remaining ciphertext goes into the same PNG's extension.
export function fitCover(cover: Cover, bytes: number): Cover {
  const { w, h } = cover;
  check(
    Number.isInteger(w) &&
      Number.isInteger(h) &&
      w > 0 &&
      h > 0 &&
      Math.max(w, h) <= 16384 &&
      w * h <= MAX_PIXELS,
    "Invalid cover dimensions.",
  );
  if (w * h * 3 >= bytes * 8) return cover;
  const scale = Math.sqrt(Math.ceil((bytes * 8) / 3) / (w * h));
  let width = Math.ceil(w * scale),
    height = Math.ceil(h * scale);
  if (width * height > MAX_PIXELS || Math.max(width, height) > 16384) {
    const maxScale = Math.min(
      16384 / Math.max(w, h),
      Math.sqrt(MAX_PIXELS / (w * h)),
    );
    width = Math.max(w, Math.floor(w * maxScale));
    height = Math.max(h, Math.floor(h * maxScale));
  }
  return { ...cover, w: width, h: height, resized: true };
}
export async function inspectCover(file: File): Promise<Cover> {
  check(
    file.size > 0 && file.size <= 128 * 1024 ** 2,
    "Choose a non-empty cover up to 128 MiB.",
  );
  const head = new Uint8Array(await file.slice(0, 33).arrayBuffer());
  const isPng = signature.every((v, i) => v === head[i]);
  if (isPng && head.length === 33) coverSize(read(head, 16), read(head, 20));
  // Render vectors only as isolated image resources, never as document markup.
  if (isPng && file.type !== "image/png")
    file = new File([file], file.name, { type: "image/png" });
  const src =
    !isPng && /\.svg$/i.test(file.name)
      ? file.slice(0, file.size, "image/svg+xml")
      : file;
  const url = URL.createObjectURL(src);
  const image = new Image();
  try {
    await new Promise<void>((ok, no) => {
      image.onload = () => ok();
      image.onerror = () =>
        no(
          Error("Cannot read " + file.name + ". Try saving it as PNG or JPEG."),
        );
      image.src = url;
    });
    const width = image.naturalWidth,
      height = image.naturalHeight;
    const { w, h } = coverSize(width, height);
    const resized = w !== width || h !== height;
    // Reuse the original disk-backed file when the worker can decode it.
    if (!resized && src.type !== "image/svg+xml") {
      const bitmap = await createImageBitmap(file).catch(() => null);
      if (bitmap) {
        const matches = bitmap.width === w && bitmap.height === h;
        bitmap.close();
        if (matches) return { w, h, file };
      }
    }
    // Fall back for SVG, orientation differences and browser-only decoders.
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    try {
      const ctx = canvas.getContext("2d");
      check(ctx, "Image canvas unavailable.");
      ctx.drawImage(image, 0, 0, w, h);
      const blob = await new Promise<Blob | null>((ok) =>
        canvas.toBlob(ok, "image/png"),
      );
      check(blob, "Cannot render this cover. Choose a smaller image.");
      return {
        w,
        h,
        file: new File([blob], file.name, { type: "image/png" }),
        resized,
      };
    } finally {
      canvas.width = canvas.height = 0;
    }
  } finally {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

// Store color bytes exactly. Never rely on a canvas to read embedded bits.
// Rasterize in horizontal strips so large covers never require a full
// output canvas, a second full RGBA copy and a third filtered frame.
async function raster(
  { w, h, file }: Cover,
  data: Bytes,
  progress?: (n: number) => void,
) {
  const channels = file ? 4 : 3;
  const stride = w * channels + 1;
  const rows = Math.min(h, Math.max(1, Math.floor(1024 ** 2 / stride)));
  const image = file ? await createImageBitmap(file) : null;
  const canvas = image ? new OffscreenCanvas(w, rows) : null;
  const ctx = canvas?.getContext("2d");
  const blocks: Uint8Array[] = [];
  const compressor = new Zlib({ level: 1 }, (block) => blocks.push(block));
  let bit = 0;
  try {
    for (let y = 0; y < h; y += rows) {
      const count = Math.min(rows, h - y);
      const b = new Uint8Array(stride * count);
      if (image) {
        check(ctx, "Image canvas unavailable.");
        ctx.clearRect(0, 0, w, rows);
        ctx.drawImage(image, 0, -y, w, h);
        const pixels = ctx.getImageData(0, 0, w, count).data;
        for (let r = 0; r < count; r++)
          b.set(pixels.subarray(r * w * 4, (r + 1) * w * 4), r * stride + 1);
      } else {
        for (let r = 0; r < count; r++) {
          const v = (r + y) / h;
          for (let x = 0, i = r * stride + 1; x < w; x++, i += 3) {
            const a = Math.floor(
              16 * (v + 0.1 * Math.sin((6 * x) / w + v * 4)),
            );
            b[i] = 28 + a * 2;
            b[i + 1] = 80 + a * 5;
            b[i + 2] = 115 + a * 4;
          }
        }
      }
      for (let i = 0; i < w * count * 3 && bit < data.length * 8; i++, bit++) {
        const j = channelOffset(i, w, channels);
        b[j] = (b[j] & 254) | ((data[bit >> 3] >> (7 - (bit & 7))) & 1);
      }
      compressor.push(b, y + count === h);
      progress?.((y + count) / h);
    }
    check(bit === data.length * 8);
    return { compressed: join(...blocks), channels };
  } finally {
    image?.close();
    if (canvas) canvas.width = canvas.height = 0;
  }
}
async function unpack(png: Bytes) {
  const { w, h } = dimensions(png);
  check(
    png[24] === 8 &&
      (png[25] === 2 || png[25] === 6) &&
      !png[26] &&
      !png[27] &&
      !png[28],
  );
  const n = read(png, 33);
  check(
    n + 57 === png.length &&
      read(png, 37) === 0x49444154 &&
      read(png, 41 + n) === crc(png.subarray(37, 41 + n)) &&
      read(png, n + 45) === 0 &&
      read(png, n + 49) === 0x49454e44 &&
      read(png, n + 53) === 0xae426082,
  );
  const channels = png[25] === 6 ? 4 : 3;
  const b = new Uint8Array((w * channels + 1) * h);
  const reader = new Blob([png.subarray(41, 41 + n)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"))
    .getReader();
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      check(offset + value.length <= b.length);
      b.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  check(offset === b.length);
  for (let i = 0; i < b.length; i += w * channels + 1) check(!b[i]);
  return { w, h, b, channels };
}
// Each row starts with a filter byte. For RGBA, skip one alpha byte
// after every three color bytes. Use exactly the same mapping in both directions.
function channelOffset(i: number, w: number, channels: number) {
  return (
    1 + i + Math.floor(i / (w * 3)) + (channels === 4 ? Math.floor(i / 3) : 0)
  );
}
export interface Codec {
  id: number;
  capacity: (cover: Cover) => number;
  embed: (
    cover: Cover,
    data: Bytes,
    progress?: (fraction: number) => void,
  ) => Promise<Bytes>;
  extract: (png: Bytes, n: number) => Promise<Bytes>;
}
export const rgbLsb: Codec = {
  id: 1,
  capacity: ({ w, h }) => Math.floor((w * h * 3) / 8),
  async embed(cover, data, progress) {
    const { w, h } = cover;
    check(
      w > 0 &&
        h > 0 &&
        w * h <= MAX_PIXELS &&
        data.length <= this.capacity(cover),
      "Insufficient cover capacity",
    );
    const { compressed, channels } = await raster(cover, data, progress);
    return join(
      signature,
      chunk(
        "IHDR",
        join(u32(w), u32(h), Uint8Array.of(8, channels === 4 ? 6 : 2, 0, 0, 0)),
      ),
      chunk("IDAT", compressed),
      chunk("IEND", new Uint8Array()),
    );
  },
  async extract(png, n) {
    const { w, h, b, channels } = await unpack(png);
    check(n <= this.capacity({ w, h }));
    const data = new Uint8Array(n);
    for (let i = 0; i < n * 8; i++) {
      const j = channelOffset(i, w, channels);
      data[i >> 3] |= (b[j] & 1) << (7 - (i & 7));
    }
    return data;
  },
};
