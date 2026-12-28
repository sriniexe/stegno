import { zlibSync } from "fflate";
import { check, join, utf, type Bytes } from "./keys.ts";
const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
export const MAX_IMAGE = 52 * 1024 ** 2;
export const MAX_PIXELS = 4096 ** 2;
export type Cover = { w: number; h: number; file?: File };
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
function chunk(name: string, data: Bytes) {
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
    "Cover must be 3–16,777,216 pixels, up to 16,384 per side.",
  );
  return { w, h };
}
export async function inspectCover(file: File): Promise<Cover> {
  check(file.size <= MAX_IMAGE, "PNG exceeds 52 MiB.");
  return {
    ...dimensions(new Uint8Array(await file.slice(0, 33).arrayBuffer())),
    file,
  };
}
// RGB8, non-interlaced, filter zero. Fixed profile avoids canvas color conversion during recovery.
async function raster({ w, h, file }: Cover) {
  const stride = w * 3 + 1;
  const b = new Uint8Array(stride * h);
  if (file) {
    const image = await createImageBitmap(file);
    try {
      check(
        image.width === w && image.height === h,
        "Unexpected PNG dimensions",
      );
      const ctx = new OffscreenCanvas(w, h).getContext("2d");
      check(ctx, "PNG canvas unavailable");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      for (let y = 0, j = 0; y < h; y++)
        for (let i = y * stride + 1; i < (y + 1) * stride; i += 3, j += 4) {
          b[i] = pixels[j];
          b[i + 1] = pixels[j + 1];
          b[i + 2] = pixels[j + 2];
        }
    } finally {
      image.close();
    }
  } else {
    for (let y = 0; y < h; y++)
      for (let x = 0, i = y * stride + 1; x < w; x++, i += 3) {
        const a = Math.floor(
          16 * (y / h + 0.1 * Math.sin((6 * x) / w + (y / h) * 4)),
        );
        b[i] = 28 + a * 2;
        b[i + 1] = 80 + a * 5;
        b[i + 2] = 115 + a * 4;
      }
  }
  return b;
}
async function unpack(png: Bytes) {
  const { w, h } = dimensions(png);
  check(png[24] === 8 && png[25] === 2 && !png[26] && !png[27] && !png[28]);
  const n = read(png, 33);
  check(
    n + 57 === png.length &&
      read(png, 37) === 0x49444154 &&
      read(png, 41 + n) === crc(png.subarray(37, 41 + n)) &&
      read(png, n + 45) === 0 &&
      read(png, n + 49) === 0x49454e44 &&
      read(png, n + 53) === 0xae426082,
  );
  const b = new Uint8Array((w * 3 + 1) * h);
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
  for (let i = 0; i < b.length; i += w * 3 + 1) check(!b[i]);
  return { w, h, b };
}
export interface Codec {
  id: number;
  capacity: (cover: Cover) => number;
  embed: (cover: Cover, data: Bytes) => Promise<Bytes>;
  extract: (png: Bytes, n: number) => Promise<Bytes>;
}
export const rgbLsb: Codec = {
  id: 1,
  capacity: ({ w, h }) => Math.floor((w * h * 3) / 8),
  async embed(cover, data) {
    const { w, h } = cover;
    check(
      w > 0 &&
        h > 0 &&
        w * h <= MAX_PIXELS &&
        data.length <= this.capacity(cover),
      "Insufficient cover capacity",
    );
    const b = await raster(cover);
    for (let i = 0, j = 0; i < data.length * 8; i++) {
      if (j % (w * 3 + 1) === 0) j++;
      b[j] = (b[j] & 254) | ((data[i >> 3] >> (7 - (i & 7))) & 1);
      j++;
    }
    return join(
      signature,
      chunk("IHDR", join(u32(w), u32(h), Uint8Array.of(8, 2, 0, 0, 0))),
      chunk("IDAT", new Uint8Array(zlibSync(b, { level: 1 }))),
      chunk("IEND", new Uint8Array()),
    );
  },
  async extract(png, n) {
    const { w, h, b } = await unpack(png);
    check(n <= this.capacity({ w, h }));
    const data = new Uint8Array(n);
    for (let i = 0, j = 0; i < n * 8; i++) {
      if (j % (w * 3 + 1) === 0) j++;
      data[i >> 3] |= (b[j++] & 1) << (7 - (i & 7));
    }
    return data;
  },
};
