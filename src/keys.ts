import {
  CipherSuite,
  DhkemX25519HkdfSha256,
  HkdfSha256,
  Aes256Gcm,
} from "@hpke/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
export type Bytes = Uint8Array<ArrayBuffer>;
export const utf = (s: string) => new TextEncoder().encode(s);
export const hex = bytesToHex;
export const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
export function check(
  ok: unknown,
  msg = "Invalid or damaged container",
): asserts ok {
  if (!ok) throw Error(msg);
}
export function join(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
}
export const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});
export type Vault = {
  version: 1;
  name: string;
  id: string;
  pub: string;
  salt: string;
  iv: string;
  box: string;
};
export type Session = { id: string; pair: CryptoKeyPair };
const fingerprint = (pub: Uint8Array) => hex(sha256(pub).slice(0, 16));
function aad(v: Vault) {
  return utf(
    JSON.stringify(["StegoVault key", 1, v.name, v.id, v.pub, v.salt, v.iv]),
  );
}
async function derive(password: string, salt: string) {
  check(
    password.length >= 12 && password.length <= 1024,
    "Use 12–1024 characters for your password.",
  );
  const bytes = utf(password);
  try {
    const base = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, [
      "deriveKey",
    ]);
    return await crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        iterations: 600000,
        salt: new Uint8Array(hexToBytes(salt)),
      },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    bytes.fill(0);
  }
}
function validName(name: string) {
  check(
    typeof name === "string" &&
      name.trim().length > 0 &&
      name.length <= 48 &&
      !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name),
    "Invalid vault name",
  );
}
export function parseBackup(text: string): Vault {
  check(text.length <= 4096, "Invalid backup");
  const v = JSON.parse(text);
  check(v?.version === 1 && Object.keys(v).length === 7, "Unknown key format");
  validName(v.name);
  for (const [field, size] of [
    [v.id, 32],
    [v.pub, 64],
    [v.salt, 32],
    [v.iv, 24],
    [v.box, 128],
  ]) {
    check(
      typeof field === "string" &&
        field.length === size &&
        /^[0-9a-f]+$/.test(field),
      "Invalid key data",
    );
  }
  check(v.id === fingerprint(hexToBytes(v.pub)), "Wrong vault identifier");
  return v;
}
export async function createVault(
  name: string,
  password: string,
): Promise<Vault> {
  validName(name);
  const pair = await suite.kem.generateKeyPair();
  const pub = new Uint8Array(
    await suite.kem.serializePublicKey(pair.publicKey),
  );
  const v: Vault = {
    version: 1,
    name,
    id: fingerprint(pub),
    pub: hex(pub),
    salt: hex(random(16)),
    iv: hex(random(12)),
    box: "",
  };
  const key = await derive(password, v.salt);
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  try {
    v.box = hex(
      new Uint8Array(
        await crypto.subtle.encrypt(
          {
            name: "AES-GCM",
            iv: new Uint8Array(hexToBytes(v.iv)),
            additionalData: aad(v),
          },
          key,
          raw,
        ),
      ),
    );
    return parseBackup(JSON.stringify(v));
  } finally {
    raw.fill(0);
  }
}
export async function unlock(v: Vault, password: string): Promise<Session> {
  parseBackup(JSON.stringify(v));
  const key = await derive(password, v.salt);
  let raw: Bytes | undefined;
  try {
    raw = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: new Uint8Array(hexToBytes(v.iv)),
          additionalData: aad(v),
        },
        key,
        new Uint8Array(hexToBytes(v.box)),
      ),
    );
    const pair = {
      privateKey: await crypto.subtle.importKey("pkcs8", raw, "X25519", false, [
        "deriveBits",
      ]),
      publicKey: await suite.kem.deserializePublicKey(hexToBytes(v.pub)),
    };
    // Validate the pair before using or persisting an imported backup.
    const challenge = random(32);
    const { enc, ct } = await suite.seal(
      { recipientPublicKey: pair.publicKey },
      challenge,
    );
    check(
      hex(new Uint8Array(await suite.open({ recipientKey: pair, enc }, ct))) ===
        hex(challenge),
    );
    return { id: v.id, pair };
  } catch {
    throw Error("Incorrect password or damaged key backup.");
  } finally {
    raw?.fill(0);
  }
}
