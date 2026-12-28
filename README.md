# StegoVault

Convert files and folders to viewable `.png` images carrying encrypted data in your browser. Keep the parts yourself. Restore them with the corresponding local vault or its password-encrypted recovery backup.

**Review build.** Use synthetic or disposable test files. An independent cryptographic review and production-origin privacy verification are still pending. Read [the threat model](SECURITY.md) and [the v1 format](FORMAT.md).

## Run locally

Use Node.js 24 and npm. From the repository root run

```sh
npm ci
npm run build
npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173) in a current browser. Use the same origin and browser profile to return to your vault. The loopback server serves static files only. No backend, accounts, secrets or environment variables are needed. Directly opening index.html from disk is unsupported.

1. Select **New vault**, choose a name and set a strong, unique password. Only one vault is unlocked at a time in each tab.
2. Open **Key Manager** and download your encrypted `.stgvkey`. Test the backup by importing it in another browser profile. The dashboard tracks backup requests and imports, and cannot verify where you saved the file.
3. Open **Encode**, select files or a folder, then drop images into **Cover images** or use generated covers. PNG, JPEG, WebP, GIF, BMP, AVIF, SVG and other browser-readable images are supported. Animated images contribute a single frame. Use automatic splitting for large selections. Save **every** output part before leaving the page. The single PNG option uses the first cover only. For one small image, use **Resize cover** if offered.
4. Open **Decode**, select the original PNGs (or a legacy `.stgv` set) together and unlock the matching vault. Import the backup if prompted. Save and unpack the verified ZIP to restore the hierarchy. Keep originals until you have checked a full round trip.
5. Lock the vault when finished. A lock cancels active work and discards download links. A password cannot recover a deleted key without a backup.

## Design and limits

The static TypeScript and Tailwind frontend uses esbuild, browser Web Crypto, [hpke-js](https://github.com/dajiaji/hpke-js), noble hashes and fflate. A dedicated worker processes bounded records with backpressure from the output writer. The app uses the File System Access API when available and browser downloads elsewhere. The key store holds encrypted key records and limited local metadata. Conversion uses no file upload service. Loading the page and its worker still fetches static assets from the origin.

| Resource | v1 limit |
|---|---|
| Source | 512 MiB total, 10,000 entries, 64 levels |
| Cover inputs | Up to 512 images, 128 MiB and 100 megapixels each, subject to browser decoding limits |
| Output PNGs | Up to 16,777,216 pixels each, 16,384 pixels per side. Larger covers are automatically scaled down. |
| Generated covers | Up to 1.5 MiB payload per automatic part or 6 MiB in single mode, including framing and tags |
| Download fallback | 512 MiB combined output buffer, subject to browser and device limits |
| Compression | Optional, per eligible file, only retained when smaller |

Prefer direct saving for large sets. Browser download limits and destination free space vary. The app bounds buffered output and handles write failures. A browser cannot reliably report free space at an arbitrary download destination. Check space first and verify completed downloads. The file-only directory picker omits empty folders. Use the native directory picker or supported folder drag-and-drop for those. Duplicate leaf names in distinct directories are supported. Duplicate or ambiguous full paths are rejected.

Keep each original PNG intact. Editing, resizing, stripping metadata or sending as a compressed photo can destroy recovery information. Share as a file to preserve the bytes. The PNG contains identifiable StegoVault metadata. Steganography adds storage overhead and does not conceal the existence of a container. Confidentiality depends on keys. Encryption does not authenticate the sender.

## Validation

```sh
npm test
npx playwright install --with-deps chromium firefox webkit
npm run browser
```

The browser suite launches its own loopback server after a build. It checks synthetic input, real encrypted backup downloads, deletion, recovery across browser engines, cancellation, mixed-format image covers, transparent output, resizing, and the request allowlist. In Chromium, picker handles are supplied by the test using a temporary browser filesystem. It tests actual streamed writes and injects a disk-full error to verify abort handling. OS-native picker dialogs require a separate manual check. The test accepts BROWSERS as a comma-separated list and optional CHROME and WEBKIT executable paths.

The engine suite covers wrong credentials and keys, invalid paths, empty directories, duplicate names, insufficient capacity, missing and mixed parts, changed ciphertext with a recomputed checksum, SHA-256 failure, and large random binary data. Set MIB to change the default 16 MiB benchmark.

A local Node.js 24 run with the original v1 framing with 67,109,121 random bytes generated 43 parts totaling 129,212,931 bytes. Encoding took 21.53 s and decoding with verification took 6.75 s. This is a single environment measurement, not a browser performance guarantee.

## Deployment after review

Serve only `dist/` from a dedicated HTTPS origin at the site root. Vercel settings are in vercel.json. Cloudflare Pages can run `npm run build` and publish `dist/`, which includes _headers. Disable analytics, injected scripts and automatic asset transformations. Pin and review the build inputs.

Before public release, inspect the actual response headers and bundles. Run the browser suite with TEST_ORIGIN set to the candidate HTTPS origin without a trailing slash. Use disposable profiles and synthetic data. Independently inspect requests, WebSocket connections, redirects, URLs, bodies and host logs through creation, unlock, encode, decode, cancellation, backup and recovery. Verify there are no uploads or secret-bearing requests. Repeat following hosting or dependency changes.
