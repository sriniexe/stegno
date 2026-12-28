# StegoVault v1

File extensions are hints only. Integers in the container and archive framing are unsigned big-endian. Byte ranges below include the start and exclude the end.

## PNG part layout

Each conversion produces one standard PNG with its normal eight-byte signature. The private ancillary chunk `stGV` follows IHDR at byte 33. Its length is 180, followed by its four-byte type, the header below, and a four-byte PNG CRC over type and header. Ciphertext starts in the color channels and may continue in private chunks as described below. Removing this chunk loses the key envelope. Save the original file without processing it through a photo editor or messaging compressor.

Header offsets below are relative to the start of chunk data (file byte 41). For legacy `.stgv` parts the same header starts at file byte zero and the bare PNG follows it at byte 180. The reader recognizes both layouts from their bytes.

| Bytes | Meaning |
|---|---|
| 0–4 | ASCII STGV |
| 4–8 | Version 1, codec 1, suite 1, flags 0 or 1 (one byte each) |
| 8–24 | First 16 bytes of SHA-256 of the raw X25519 recipient public key |
| 24–40 | Random set ID |
| 40–48 | Random AES-GCM nonce prefix |
| 48–52 | Part index from zero |
| 52–56 | Total part count |
| 56–60 | Total archive plaintext length in bytes before record encryption |
| 60–64 | Offset into concatenated ciphertext, including tags |
| 64–68 | Number of embedded ciphertext bytes |
| 68–100 | RFC 9180 encapsulated key |
| 100–148 | HPKE ciphertext for the 32-byte content key, including 16-byte tag |
| 148–180 | SHA-256 of header bytes 0–148 followed by the bare PNG, excluding the entire stGV chunk |

New encodes use index 0, count 1, offset 0 and the full encrypted length. For legacy sets, sort by index. Require one complete contiguous set, no gaps or duplicates and identical shared fields. Compute the binding value B as SHA-256 over bytes 0–68 of every part in index order, concatenated. The outer checksum detects damage. It does not authenticate cover aesthetics. A third party could replace unrelated pixels and recompute the checksum. Only successfully authenticated content may be restored.

## Suite 1

Use [RFC 9180](https://www.rfc-editor.org/rfc/rfc9180.html) Base mode with DHKEM(X25519, HKDF-SHA256), HKDF-SHA256 and AES-256-GCM (IDs 0x0020, 0x0001, 0x0002). Seal a fresh random 32-byte content key once per conversion with a fresh ephemeral key, UTF-8 info string `StegoVault v1 content key` and associated data B. Repeat this same envelope in all parts. HPKE handles the KEM and wrapping key schedule.

Seal the archive in successive 262,144-byte plaintext records. Only the final record may be shorter. The AES-256-GCM nonce is the 8-byte prefix followed by the 4-byte record number from zero. Associated data is B followed by that same 4-byte number. Append the full 16-byte tag to each ciphertext. The resulting stream must be exactly N + 16 × ceil(N / 262144) bytes for archive length N. Part boundaries may cut across records. Never reuse a content key for another conversion.

## Codec 1

Write one ciphertext bit in each successive R, G and B low bit, scanning left to right, top to bottom, high bit of each payload byte first. Capacity is floor(3 × width × height / 8). Exclude PNG filter bytes and the alpha channel. The encoder renders one frame locally, preserves transparency, discards source image metadata and emits an 8-bit noninterlaced truecolor PNG. Generated covers use RGB and custom images use RGBA. After removing private chunks, only IHDR, a single IDAT using filter 0 per row, and IEND remain. Decode the bytes directly without rendering. Validate chunk lengths, CRCs and exact inflated size. Editing, optimizing or recompressing even a visually identical image may break this profile.

## Automatic sizing and extensions

Use the encrypted byte count, including all record tags. Start with a normalized custom cover or a generated 64 × 64 square. Keep it if sufficient. Otherwise scale both dimensions by the square root of required pixels divided by current pixels, rounding each dimension up. Enforce 33,554,432 total pixels and 16,384 pixels per side, reducing the scale and rounding down where necessary.

* Flag 0 stores all ciphertext in RGB. Legacy multipart sets also use this flag.
* Flag 1 requires a single image. Fill the whole RGB capacity in bytes. Store the remaining ciphertext in consecutive private `stGD` chunks immediately after IDAT and before IEND. Each chunk contains 1,048,576 bytes except the last, which contains exactly the remaining 1–1,048,576 bytes. The extension can start in the middle of an encrypted record.
* Reject all other flags. Check the total length, chunk types, lengths and PNG CRCs. The outer checksum includes the entire extension. The authenticated header binds the flag and stream length. Feed the concatenated bytes through the unchanged AES-GCM record and file verification steps.

## Archive stream

Until the authenticated length is exhausted, read a 4-byte metadata length and a UTF-8 JSON object with path, dir (boolean), size, time (Unix milliseconds) and stored (stored length). Directory entries contain no data. For each file, read stored bytes followed by the 32-byte SHA-256 of the original bytes. Equal stored and size means uncompressed. A smaller stored value means one zlib stream, with exact output size enforced. Verify every file, including zero-length files. Optional compression operates on files up to 4 MiB with a 16 MiB cache budget, only retaining a saving above 8 bytes.

Reconstruction writes a new ZIP of regular files and directories. No external archive is unpacked. Reject absolute, unsafe, reserved or conflicting paths, including case and normalization collisions. Use forward slashes. ZIP timestamps are approximate and clamped to a portable range. Permissions, links, extended attributes and creation times are not preserved.

## Encrypted key backups

The JSON record holds version 1, name, id, pub, salt, iv and box. Binary fields use lowercase hexadecimal. Derive a 256-bit AES key with PBKDF2-HMAC-SHA256, 600,000 iterations, a 16-byte random salt and the UTF-8 password without normalization. Encrypt the 48-byte X25519 PKCS#8 private key with AES-GCM, a random 12-byte IV and a 16-byte tag. Associated data is the UTF-8 ECMAScript JSON.stringify serialization of the array ["StegoVault key",1,name,id,pub,salt,iv]. Verify the fingerprint and prove private/public consistency with a fresh encapsulation challenge before accepting a backup. Recovered private keys are imported as non-exportable CryptoKeys.
