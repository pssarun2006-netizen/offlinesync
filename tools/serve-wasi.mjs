import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  readFile,
  writeFile,
  rename,
  mkdir,
  mkdtemp,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const samples = new Set([
  "online",
  "double_entry",
  "reversed",
  "lost_reply",
  "availability",
]);
const assets = {
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/style.css": ["style.css", "text/css"],
};
const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};
async function simulate(body, modulePath, nativeExecutable) {
  const steps = body.step_limit ?? 10000,
    policy = body.policy ?? "local";
  if (
    !Number.isInteger(steps) ||
    steps < 1 ||
    steps > 10000 ||
    typeof policy !== "string" ||
    !body.fixture ||
    typeof body.fixture !== "object"
  )
    throw new Error("Invalid fixture, policy or step limit");
  const dir = await mkdtemp(join(tmpdir(), "offline-sync-request-"));
  try {
    await writeFile(join(dir, "fixture.json"), JSON.stringify(body.fixture));
    const args = [
      "--no-warnings",
      join(root, "tools", "run-wasi.mjs"),
      modulePath,
      "run",
      "fixture.json",
      "--policy",
      policy,
      "--steps",
      String(steps),
      "--out",
      "report.json",
    ];
    await new Promise((ok, fail) => {
      const child = spawn(
        nativeExecutable || process.execPath,
        nativeExecutable ? args.slice(3) : args,
        {
          cwd: dir,
          windowsHide: true,
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
      let error = "";
      child.stderr.on("data", (part) => {
        if (error.length < 4000) error += part;
      });
      child.once("error", fail);
      child.once("exit", (code) =>
        code === 0
          ? ok()
          : fail(new Error(error.trim() || "Simulator exited with " + code)),
      );
    });
    return JSON.parse(await readFile(join(dir, "report.json"), "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function createLabHandler(modulePath, runs, nativeExecutable) {
  await mkdir(runs, { recursive: true });
  await readFile(nativeExecutable || modulePath);
  return async (req, res) => {
    try {
      let path = new URL(req.url, "http://localhost").pathname;
      if (path === "/lab" || path === "/lab/") path = "/";
      if (req.method === "GET" && Object.hasOwn(assets, path)) {
        const [file, type] = assets[path];
        const data = await readFile(join(root, "web", "dist", file));
        res.writeHead(200, { "Content-Type": type });
        res.end(data);
        return;
      }
      const sample = path.match(/^\/samples\/([a-z_]+)$/);
      if (req.method === "GET" && sample && samples.has(sample[1])) {
        json(
          res,
          200,
          JSON.parse(
            await readFile(
              join(root, "scenarios", sample[1] + ".json"),
              "utf8",
            ),
          ),
        );
        return;
      }
      if (req.method === "POST" && path === "/runs") {
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 1048576) {
            json(res, 413, { error: "Request too large" });
            return;
          }
          chunks.push(chunk);
        }
        let report;
        try {
          report = await simulate(
            JSON.parse(Buffer.concat(chunks).toString("utf8")),
            modulePath,
            nativeExecutable,
          );
        } catch (e) {
          json(res, 422, { error: e.message });
          return;
        }
        const id = randomUUID();
        await writeFile(join(runs, id + ".tmp"), JSON.stringify(report));
        await rename(join(runs, id + ".tmp"), join(runs, id + ".json"));
        const { status, summary, first_violation } = report;
        json(res, 201, { id, status, summary, first_violation });
        return;
      }
      const match = path.match(/^\/runs\/([a-f0-9-]{1,40})(\/fixture)?$/);
      if (req.method === "GET" && match) {
        const r = JSON.parse(
          await readFile(join(runs, match[1] + ".json"), "utf8"),
        );
        json(
          res,
          200,
          match[2]
            ? {
                schema_version: 1,
                fixture: r.fixture,
                step_limit: r.step_limit,
                policy: r.policy,
              }
            : r,
        );
        return;
      }
      json(res, 404, { error: "Unknown route" });
    } catch (e) {
      json(res, e.code === "ENOENT" ? 404 : 500, {
        error: e.code === "ENOENT" ? "Not found" : "Request failed",
      });
    }
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const modulePath = resolve(
    process.argv[2] || join(root, "build-wasi", "offline-sync.wasm"),
  );
  const port = Number(process.argv[3] || 8080);
  const handler = await createLabHandler(
    modulePath,
    resolve(process.env.LAB_RUNS || join(root, "runs")),
  );
  createServer(handler).listen(port, "127.0.0.1", () =>
    console.log("OfflineSync Lab at http://127.0.0.1:" + port),
  );
}
