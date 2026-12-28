import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";
await rm("dist", { recursive: true, force: true });
await cp("public", "dist", { recursive: true });
await build({
  entryPoints: ["src/app.ts", "src/worker.ts"],
  bundle: true,
  platform: "browser",
  target: "es2022",
  outdir: "dist",
  format: "esm",
  minify: true,
  external: ["node:crypto", "crypto"],
});
