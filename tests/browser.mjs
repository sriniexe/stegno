import { chromium, firefox, webkit } from "playwright";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rgbLsb } from "../src/png.ts";
const url = process.env.TEST_ORIGIN || "http://127.0.0.1:4173";
const server = process.env.TEST_ORIGIN
  ? null
  : spawn(process.execPath, ["server.mjs"], {
      stdio: ["ignore", "pipe", "inherit"],
    });
if (server) await once(server.stdout, "data");
const engines = { chromium, firefox, webkit };
const password = "Local synthetic sample password";
const sample = Buffer.from("private binary data \0\0😍");
const cover = await rgbLsb.embed({ w: 320, h: 240 }, new Uint8Array(0));
let previous;
try {
  for (const name of (process.env.BROWSERS || "chromium,firefox,webkit").split(
    ",",
  )) {
    const browser = await engines[name].launch(
      name === "chromium" && process.env.CHROME
        ? { executablePath: process.env.CHROME, args: ["--disable-gpu"] }
        : name === "webkit" && process.env.WEBKIT
          ? { executablePath: process.env.WEBKIT }
          : {},
    );
    const context = await browser.newContext({ acceptDownloads: true });
    const p = await context.newPage();
    const requests = [],
      errors = [];
    p.setDefaultTimeout(7000);
    context.on("request", (r) => requests.push([r.method(), r.url()]));
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error") console.error(name, m.text());
    });
    const click = (a) =>
      p
        .locator('[data-action="' + a + '"]')
        .first()
        .click();
    const submit = () => p.locator("form button").click();
    const upload = (id, payload) => p.locator("#" + id).setInputFiles(payload);
    async function download(selector) {
      const [d] = await Promise.all([
        p.waitForEvent("download"),
        p.locator(selector).first().click(),
      ]);
      return {
        name: d.suggestedFilename(),
        buffer: await readFile(await d.path()),
        mimeType: "application/octet-stream",
      };
    }
    async function recover(backup, container) {
      await click("go:decode");
      await upload("files", container);
      await p.getByText("Set complete", { exact: false }).waitFor();
      await upload("recovery", backup);
      await p.fill("#password", password);
      await submit();
      await click("convert");
      const zip = await download('[data-action="save:0"]');
      assert.deepEqual(Buffer.from(unzipSync(zip.buffer)["demo.bin"]), sample);
    }
    try {
      await p.goto(url);
      await click("new");
      await p.fill("#name", "test <vault>");
      await p.fill("#password", password);
      await p.fill("#confirm", password);
      await submit();
      await click("go:keys");
      const backup = await download('[data-action^="export:"]');
      assert.ok(!backup.buffer.includes(password));
      await click("lock");
      await p.locator('[data-action^="unlock:"]').click();
      await p.fill("#password", "incorrect password");
      await submit();
      await p.getByText("Incorrect password", { exact: false }).waitFor();
      await p.fill("#password", password);
      await submit();
      await click("go:encode");
      await upload("files", {
        name: "demo.bin",
        mimeType: "application/octet-stream",
        buffer: sample,
      });
      await upload("images", {
        name: "cover.png",
        mimeType: "image/png",
        buffer: Buffer.from(cover),
      });
      await click("convert");
      const container = await download('[data-action="save:0"]');
      assert.match(container.name, /\.png$/);
      assert.equal(
        container.buffer.subarray(0, 8).toString("hex"),
        "89504e470d0a1a0a",
      );
      const size = await p.locator(".pngPreview").evaluate(async (img) => {
        await img.decode();
        return [img.naturalWidth, img.naturalHeight];
      });
      assert.deepEqual(size, [320, 240]);
      const storage = await p.evaluate(() => JSON.stringify(localStorage));
      assert.ok(
        !storage.includes("demo.bin") &&
          !storage.includes(password) &&
          !storage.includes("private binary data"),
      );
      p.on("dialog", (d) => d.accept());
      await click("go:keys");
      await p.locator('[data-action^="delete:"]').click();
      await p.fill("#confirm", "DELETE");
      await submit();
      await recover(backup, container);
      if (previous) {
        await click("go:dashboard");
        await recover(...previous);
      }
      previous = [backup, container];
      await click("go:encode");
      await upload("files", {
        name: "cancel.bin",
        mimeType: "application/octet-stream",
        buffer: Buffer.alloc(4 * 1024 * 1024),
      });
      await click("convert");
      await click("cancel");
      await p.getByText("Conversion cancelled.").waitFor();
      assert.equal(await p.locator('[data-action^="save:"]').count(), 0);
      if (name === "chromium") {
        // Supply synthetic picker handles in the isolated test origin. Exercise the actual
        // FileSystemWritableFileStream implementation and inspect committed bytes.
        await p.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const input = await root.getDirectoryHandle("tree", { create: true });
          await input.getDirectoryHandle("blank", { create: true });
          const f = await input.getFileHandle("small.txt", { create: true });
          const w = await f.createWritable();
          await w.write("test input".repeat(100));
          await w.close();
          window.showDirectoryPicker = async (opts) =>
            opts.mode === "read" ? input : root;
          window.showSaveFilePicker = () =>
            root.getFileHandle("result.zip", { create: true });
        });
        await click("go:encode");
        await click("folder");
        await p.getByText("3 entries selected").waitFor();
        await p.check("#compress");
        await p.check("#direct");
        await click("convert");
        await p.getByText("Saved to the selected destination.").waitFor();
        const arr = await p.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          for await (const [name, folder] of root.entries()) {
            if (name.startsWith("StegoVault-")) {
              for await (const part of folder.values())
                return Array.from(
                  new Uint8Array(await (await part.getFile()).arrayBuffer()),
                );
            }
          }
        });
        const input = {
          name: "renamed.bin",
          mimeType: "application/octet-stream",
          buffer: Buffer.from(arr),
        };
        await click("go:decode");
        await upload("files", input);
        await p.getByText("Set complete", { exact: false }).waitFor();
        await p.check("#direct");
        await click("convert");
        await p.getByText("Saved to the selected destination.").waitFor();
        const result = await p.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const f = await (await root.getFileHandle("result.zip")).getFile();
          return Array.from(new Uint8Array(await f.arrayBuffer()));
        });
        const unzip = unzipSync(Uint8Array.from(result));
        assert.ok(unzip["tree/blank/"]);
        assert.equal(
          Buffer.from(unzip["tree/small.txt"]).toString(),
          "test input".repeat(100),
        );
        await p.evaluate(() => {
          window.showSaveFilePicker = async () => ({
            createWritable: async () => ({
              write: async () => {
                throw new DOMException("Storage full", "QuotaExceededError");
              },
              abort: async () => {
                document.body.dataset.aborted = "true";
              },
            }),
          });
        });
        await click("go:decode");
        await upload("files", input);
        await p.getByText("Set complete", { exact: false }).waitFor();
        await p.check("#direct");
        await click("convert");
        await p.waitForSelector('body[data-aborted="true"]');
        await p.getByText("Not enough storage", { exact: false }).waitFor();
      }

      // Each synthetic 32x20 cover holds 240 bytes. Force every format to
      // carry ciphertext and check the entire set in reverse order.
      const covers = Object.entries(
        JSON.parse(
          await readFile(new URL("./covers.json", import.meta.url), "utf8"),
        ),
      ).map(([name, b64]) => ({
        name,
        buffer: Buffer.from(b64, "base64"),
        mimeType:
          "image/" +
          (name.endsWith("svg")
            ? "svg+xml"
            : name.endsWith("jpg")
              ? "jpeg"
              : name.split(".")[1]),
      }));
      await click("go:encode");
      const payload = Buffer.alloc(240 * (covers.length - 1), 42);
      await upload("files", {
        name: "mixed.bin",
        mimeType: "application/octet-stream",
        buffer: payload,
      });
      await upload("images", covers);
      await p.getByText("Output is always PNG.", { exact: false }).waitFor();
      await click("convert");
      await p.locator(".pngPreview").waitFor();
      const rgba = await p.locator(".pngPreview").evaluate(async (img) => {
        await img.decode();
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      });
      assert.ok(Math.abs(rgba[3] - 128) <= 1);
      const all = [];
      for (let i = 0; i < covers.length; i++) {
        const file = await download('[data-action="save:' + i + '"]');
        assert.match(file.name, /\.png$/);
        all.push(file);
      }
      await click("go:decode");
      await upload("files", all.reverse());
      await p.getByText("Set complete", { exact: false }).waitFor();
      await click("convert");
      const restored = await download('[data-action="save:0"]');
      assert.deepEqual(
        Buffer.from(unzipSync(restored.buffer)["mixed.bin"]),
        payload,
      );
      await click("go:encode");
      await upload("files", {
        name: "mixed.bin",
        mimeType: "application/octet-stream",
        buffer: payload,
      });
      await upload("images", covers[0]);
      await click("enlarge");
      await click("convert");
      await p.locator(".pngPreview").waitFor();
      assert.deepEqual(errors, []);
      const allowed = [
        "/",
        "/app.js",
        "/worker.js",
        "/style.css",
        "/logo.svg",
        "/favicon.ico",
      ].map((f) => url + f);
      assert.deepEqual(
        requests.filter(
          ([method, loc]) =>
            method !== "GET" ||
            (!allowed.includes(loc) && !loc.startsWith("blob:")),
        ),
        [],
      );
      console.log(
        name,
        browser.version(),
        "passed",
        requests
          .filter(([, u]) => !u.startsWith("blob:"))
          .map(([, u]) => new URL(u).pathname),
      );
    } catch (e) {
      console.error(name, errors, await p.locator("body").innerText());
      throw e;
    } finally {
      await browser.close();
    }
  }
} finally {
  server?.kill();
}
