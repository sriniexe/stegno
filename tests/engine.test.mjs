import { readFile } from "node:fs/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { sha256 } from "@noble/hashes/sha2.js";
import { createVault, unlock, parseBackup, join, hex } from "../src/keys.ts";
import {
  readPart,
  withHeader,
  coverSize,
  fitCover,
  rgbLsb,
} from "../src/png.ts";
import { encode, decode, inspect, plan } from "../src/container.ts";
import { prepare, restore, Reader, archive } from "../src/archive.ts";
const password = "a local test passphrase";
const v = await createVault("Local", password);
const session = await unlock(v, password);
const other = await unlock(await createVault("Other", password), password);
const entry = (path, data) => ({ path, file: new File([data], path) });
const entries = [
  entry("root/folder/a.txt", "abc"),
  entry("root/a.txt", "hello"),
  { path: "root/empty" },
  entry("root/zero", ""),
];
async function pack(opts = {}, s = session) {
  const files = [];
  await encode(
    { entries, compress: false, ...opts },
    s,
    async (name, b) => {
      assert.equal(b.type, "image/png");
      files.push(new File([b], name));
    },
    () => {},
  );
  assert.equal(files.length, 1);
  return files;
}
async function open(files, s = session) {
  const chunks = [];
  await decode(
    files,
    s,
    async (b) => chunks.push(b),
    () => {},
  );
  return unzipSync(join(...chunks));
}
const files = await pack();
test("recovery backup, wrong password, tampered name, wrong private key", async () => {
  assert.equal(session.pair.privateKey.extractable, false);
  const backup = parseBackup(JSON.stringify(v));
  const recovered = await unlock(backup, password);
  await assert.rejects(unlock(backup, "wrong passphrase"));
  await assert.rejects(unlock({ ...backup, name: "forged" }, password));
  await assert.rejects(open(files, other));
  await assert.rejects(open(files, { ...other, id: session.id }));
  const zip = await open(files, recovered);
  assert.deepEqual(Object.keys(zip), [
    "root/folder/a.txt",
    "root/a.txt",
    "root/empty/",
    "root/zero",
  ]);
  assert.equal(new TextDecoder().decode(zip["root/a.txt"]), "hello");
  assert.equal(new TextDecoder().decode(zip["root/folder/a.txt"]), "abc");
});
test("empty directories and compressed contents", async () => {
  assert.deepEqual(
    Object.keys(await open(await pack({ entries: [{ path: "empty" }] }))),
    ["empty/"],
  );
  const data = new Uint8Array(800000).fill(7);
  const compressed = await pack({
    entries: [entry("files/data", data)],
    compress: true,
  });
  assert.deepEqual((await open(compressed))["files/data"], data);
});
test("invalid paths and colliding names", async () => {
  for (const paths of [
    ["../a"],
    ["a/../b"],
    ["c:/x"],
    ["x\\y"],
    ["/x"],
    ["CON.txt"],
    ["x", "X"],
    ["x", "x"],
    ["x", "x/b"],
    ["a/."],
    ["x\0y"],
  ]) {
    await assert.rejects(pack({ entries: paths.map((p) => entry(p, "x")) }));
  }
});
test("corrupt bytes, unknown version, modified ciphertext with recomputed outer checksum", async () => {
  const original = new Uint8Array(await files[0].arrayBuffer());
  for (const pos of [4, 10, 58, 79, 152, 195, original.length - 1]) {
    const data = original.slice();
    data[pos] ^= 1;
    await assert.rejects(open([new File([data], "anything")]));
  }
  const {
    parts: [{ n }],
  } = await inspect(files);
  const { h: header, png: body } = await readPart(files[0]);
  const payload = await rgbLsb.extract(
    new Uint8Array(await body.arrayBuffer()),
    n,
  );
  payload[0] ^= 1;
  const png = await rgbLsb.embed({ w: 64, h: 64 }, payload);
  const h = header.slice(0, 148);
  await assert.rejects(
    open([new File([withHeader(png, join(h, sha256(join(h, png))))], "test")]),
    { name: "OperationError" },
  );
});
test("SHA-256 check fails on changed original stream", async () => {
  const { items, total } = await prepare([entry("x", "abc")]);
  const chunks = [];
  for await (const c of archive(items)) chunks.push(c);
  chunks.at(-1)[0] ^= 1;
  await assert.rejects(
    restore(
      new Reader(
        (async function* () {
          yield* chunks;
        })(),
        total,
      ),
      async () => {},
    ),
    /SHA-256/,
  );
});
test("legacy two-part set from ff8773e restores out of order and rejects missing and duplicate parts", async () => {
  const fixture = JSON.parse(
    await readFile(new URL("./legacy.json", import.meta.url), "utf8"),
  );
  const pair = await unlock(fixture.vault, fixture.pwd);
  const a = fixture.parts.map(
    (b, i) => new File([Buffer.from(b, "base64")], i + ".png"),
  );
  assert.equal(a.length, 2);
  await assert.rejects(open([a[0]], pair), /Missing/);
  await assert.rejects(open([a[0], a[0]], pair), /duplicate/);
  await assert.rejects(open([a[0], files[0]], pair));
  const restored = await open(a.reverse(), pair);
  assert.equal(
    new TextDecoder().decode(restored["legacy.txt"]),
    "legacy multipart input",
  );
});
test("actual compressed size determines final cover size", async () => {
  const entries = [entry("file", new Uint8Array(90000))];
  const cover = { w: 32, h: 20 };
  const prepared = await prepare(entries, true);
  const expected = plan(prepared.total, cover);
  const [file] = await pack({ entries, cover, compress: true });
  const head = new DataView(await file.slice(0, 33).arrayBuffer());
  assert.equal(head.getUint32(16), expected.cover.w);
  assert.equal(head.getUint32(20), expected.cover.h);
  assert.ok(expected.cover.w < plan(90000, cover).cover.w);
});
test("extended image data is validated before restoration", async () => {
  const [file] = await pack({
    entries: [entry("test.bin", new Uint8Array(16000))],
    cover: { w: 16384, h: 1 },
  });
  const data = new Uint8Array(await file.arrayBuffer());
  assert.equal(data[48], 1);
  assert.equal((await open([file]))["test.bin"].length, 16000);
  data[data.length - 19] ^= 1;
  await assert.rejects(open([new File([data], "changed.png")]), /Corrupted/);
  await assert.rejects(open([new File([data.slice(0, -1)], "cut.png")]));
});
test("large binary round trip through one PNG including extension chunks", async () => {
  const n = Number(process.env.MIB ?? 16) * 1024 ** 2 + 257;
  const data = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536)
    crypto.getRandomValues(data.subarray(i, i + 65536));
  const start = performance.now();
  const set = await pack({ entries: [entry("raw.bin", data)] });
  const middle = performance.now();
  const out = await open(set.reverse());
  assert.equal(hex(sha256(out["raw.bin"])), hex(sha256(data)));
  console.log({
    bytes: n,
    parts: set.length,
    containerBytes: set.reduce((n, f) => n + f.size, 0),
    encodeMs: Math.round(middle - start),
    decodeAndVerifyMs: Math.round(performance.now() - middle),
  });
});

test("valid PNG framing, legacy recovery, ordinary PNG rejection", async () => {
  const f = files[0],
    data = new Uint8Array(await f.arrayBuffer());
  assert.match(f.name, /\.png$/);
  assert.equal(hex(data.slice(0, 8)), "89504e470d0a1a0a");
  assert.equal(hex(data.slice(37, 41)), "73744756");
  assert.equal(hex(data.slice(41, 45)), "53544756");
  const { h, png } = await readPart(f);
  const legacy = new File([h, png], "previous.stgv");
  assert.deepEqual(await open([legacy]), await open(files));
  await assert.rejects(
    open([new File([png], "ordinary.png")]),
    /recovery metadata/,
  );
  await assert.rejects(open([new File([data.slice(0, 200)], "short.png")]));
});
test("cover scaling and capacity checks", () => {
  assert.deepEqual(coverSize(8192, 8192), { w: 4096, h: 4096 });
  assert.deepEqual(coverSize(1, 1), { w: 2, h: 2 });
  assert.throws(() => coverSize(70000, 70000));
  const small = { w: 16, h: 16 };
  const bigger = fitCover(small, 2000);
  assert.ok(rgbLsb.capacity(bigger) >= 2000);
  const existing = { w: 1024, h: 1024 };
  assert.equal(fitCover(existing, 100), existing);
  const layout = plan(Math.ceil(8.7 * 1024 ** 2), existing);
  assert.ok(layout.cover.w > 4900 && layout.cover.w === layout.cover.h);
  assert.equal(layout.extension, 0);
  assert.ok(plan(512 * 1024 ** 2, existing).extension > 0);
  assert.equal(
    plan(512 * 1024 ** 2, existing).total,
    plan(512 * 1024 ** 2, existing).pixelBytes +
      plan(512 * 1024 ** 2, existing).extension,
  );
});
