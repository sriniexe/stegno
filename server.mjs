import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
const headers = JSON.parse(await readFile("vercel.json", "utf8")).headers[0]
  .headers;
const types = {
  "/": "text/html",
  "/index.html": "text/html",
  "/app.js": "text/javascript",
  "/worker.js": "text/javascript",
  "/style.css": "text/css",
  "/logo.svg": "image/svg+xml",
};
createServer(async (req, res) => {
  const path = req.url;
  if (req.method !== "GET" || !Object.hasOwn(types, path))
    return res.writeHead(404).end();
  res.setHeader("Content-Type", types[path]);
  for (const { key, value } of headers) res.setHeader(key, value);
  res.end(await readFile("dist" + (path === "/" ? "/index.html" : path)));
}).listen(4173, "127.0.0.1", () => console.log("http://127.0.0.1:4173"));
