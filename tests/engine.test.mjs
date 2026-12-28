import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { sha256 } from "@noble/hashes/sha2.js";
import { createVault, unlock, parseBackup, join, hex } from "../src/keys.ts";
import { rgbLsb } from "../src/png.ts";
import { encode, decode, inspect } from "../src/container.ts";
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
    { entries, covers: [], single: false, compress: false, ...opts },
    s,
    async (name, b) => files.push(new File([b], name)),
    () => {},
  );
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
  const payload = await rgbLsb.extract(original.slice(180), n);
  payload[0] ^= 1;
  const png = await rgbLsb.embed({ w: 64, h: 64 }, payload);
  const h = original.slice(0, 148);
  await assert.rejects(
    open([new File([h, sha256(join(h, png)), png], "test")]),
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
test("capacity, reordered, duplicate, missing and mixed parts", async () => {
  const covers = [
    { w: 24, h: 24 },
    { w: 48, h: 48 },
  ];
  await assert.rejects(pack({ covers, single: true }), /capacity/);
  const a = await pack({ covers }),
    b = await pack({ covers });
  assert.equal(a.length, 2);
  await assert.rejects(open([a[0]]));
  await assert.rejects(open([a[0], a[0]]));
  await assert.rejects(open([a[0], b[1]]));
  await open(a.reverse());
});
test("large binary round trip across record and PNG boundaries", async () => {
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
