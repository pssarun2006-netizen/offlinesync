import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
await mkdir("dist", { recursive: true });
await build({
  entryPoints: ["src/app.jsx"],
  bundle: true,
  outfile: "dist/app.js",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
await Promise.all(
  ["index.html", "admissions.html"].map((file) =>
    copyFile(file, "dist/" + file),
  ),
);
await build({
  entryPoints: ["src/admissions.jsx"],
  loader: { ".webp": "dataurl" },
  bundle: true,
  outfile: "dist/admissions.js",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "eof",
});
const sharedStyles = await readFile("src/interface.css", "utf8");
await Promise.all(
  ["style.css", "admissions.css"].map(async (file) => {
    const styles = await readFile(file, "utf8");
    await writeFile("dist/" + file, sharedStyles + "\n" + styles);
  }),
);
const hash = createHash("sha256");
for (const file of [
  "dist/admissions.js",
  "dist/admissions.html",
  "dist/admissions.css",
  "../live/modules/gate-policy.wasm",
  "gate-worker.js",
])
  hash.update(await readFile(file));
await writeFile(
  "dist/gate-worker.js",
  (await readFile("gate-worker.js", "utf8")).replace(
    "__BUILD__",
    hash.digest("hex").slice(0, 20),
  ),
);
