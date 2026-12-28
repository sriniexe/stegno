# StegoVault v1 design and threat model

The trusted boundary includes the browser, OS, delivered static bundle and its build chain. A malicious origin update, injected script, privileged extension, keylogger or unlocked device can read secrets. Use a reviewed, pinned build from a dedicated secure origin. Clearing site data or changing origin loses local keys. Keep an encrypted backup and its strong, unique password separately. There is no reset service.

* Protect file contents, names, timestamps and folder paths from a holder of the containers without the vault key. Authenticate the full part layout, set ID and vault fingerprint. Check each record before parsing it and each file hash before releasing the completed export.
* Use RFC 9180 HPKE Base mode via hpke-js and native Web Crypto. Anyone with the public key can create a valid set. This provides no sender identity, replay protection, or forward secrecy after recipient compromise. Treat restored files as untrusted. Never execute or preview them here.
* Public metadata includes the image, magic, sizes, part counts, stable vault fingerprint and algorithm IDs. The PNG carrier uses one RGB low bit per channel. Above the pixel limit, additional ciphertext appears in identifiable private PNG chunks. It is detectable, fragile under edits and adds substantial space. Do not use sensitive covers. Compression can leak size relationships.
* Browser storage holds password-encrypted keys, public names, identifiers, preferences and optional activity summaries. A stolen backup allows offline password guesses. Browser storage is neither tamper-proof nor a secure enclave. Explicit lock and timeout discard references. JavaScript, browser file buffers, downloads, crash dumps, swap and save dialogs preclude guaranteed memory or disk erasure.
* Constrain untrusted dimensions, paths, counts and decompression. Use a worker for conversion. Never stage plaintext in app storage. Cancel and abort pending writes on failure. A browser or OS may retain temporary downloads.
* Keep the site free of analytics, external resources, server handlers and service workers. A restrictive CSP is defense in depth. Verify the actual hosted build independently, including network traces, headers, dependencies and all key workflows, before entrusting real data.

## Release gate

Commission independent cryptographic and application review before production. Include the key lifecycle, supply chain, nonce allocation, binding of record and part metadata, hostile input handling, recovery across browsers and accidental disclosure through the host. Repeat browser and network tests against the reviewed deployment with synthetic inputs. No independent audit is implied by this implementation.
