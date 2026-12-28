import { createServer as httpServer } from "node:http";
import { createServer as httpsServer } from "node:https";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openStore, Problem, digest } from "./store.mjs";
import { rehearse } from "./rehearsal.mjs";
import { createLabHandler } from "../tools/serve-wasi.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const derive = promisify(scrypt);
const allowedAdmin = new Set([
  "add_gate",
  "issue",
  "void",
  "open",
  "closing",
  "close",
  "pair_code",
  "missing",
]);
const assets = new Map([
  ["/", ["web/dist/admissions.html", "text/html; charset=utf-8"]],
  ["/gate", ["web/dist/admissions.html", "text/html; charset=utf-8"]],
  ["/pickup", ["web/dist/admissions.html", "text/html; charset=utf-8"]],
  ["/assets/operations.js", ["web/dist/admissions.js", "text/javascript"]],
  ["/assets/operations.css", ["web/dist/admissions.css", "text/css"]],
  ["/assets/admissions.js", ["web/dist/admissions.js", "text/javascript"]],
  ["/assets/admissions.css", ["web/dist/admissions.css", "text/css"]],
  [
    "/assets/gate-policy.wasm",
    ["live/modules/gate-policy.wasm", "application/wasm"],
  ],
  ["/gate-worker.js", ["web/dist/gate-worker.js", "text/javascript"]],
]);
function fail(status, message) {
  throw new Problem(status, message);
}
function send(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}
async function jsonBody(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    fail(415, "Send application/json");
  const chunks = [];
  let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    if (n > 512 * 1024) fail(413, "Request is too large");
    chunks.push(chunk);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!v || Array.isArray(v) || typeof v !== "object") throw Error();
    return v;
  } catch {
    fail(400, "Expected a JSON object");
  }
}
async function passwordKey(password, salt) {
  if (typeof password !== "string" || Buffer.byteLength(password) > 512)
    fail(422, "Invalid password");
  return derive(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
}
function csvCell(value) {
  let text = String(value ?? "");
  if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export async function createAdmissions({
  directory,
  origin,
  tls,
  bootstrapPassword,
}) {
  const address = new URL(origin);
  if (
    !["http:", "https:"].includes(address.protocol) ||
    address.origin !== origin
  )
    throw Error("Set an origin such as https://gates.example.org");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
  if (!local && address.protocol !== "https:")
    throw Error("Gate devices require an HTTPS origin");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const store = await openStore(join(directory, "admissions.sqlite"));
  const { db } = store;
  const lab = await createLabHandler(
    join(root, "build-wasi", "offline-sync.wasm"),
    join(directory, "lab-runs"),
    process.env.LAB_EXECUTABLE,
  );
  const organizer = () =>
    db.prepare("SELECT * FROM organizers WHERE singleton=1").get();
  async function createPassword(pass) {
    if (typeof pass !== "string" || pass.length < 12)
      fail(422, "Choose a password with at least 12 characters");
    const salt = randomBytes(16).toString("hex"),
      key = await passwordKey(pass, salt);
    if (
      !db
        .prepare("INSERT OR IGNORE INTO organizers VALUES(1,?,?)")
        .run(salt, key.toString("hex")).changes
    )
      fail(409, "Organizer already exists");
  }
  if (!organizer() && bootstrapPassword)
    await createPassword(bootstrapPassword);
  if (!local && !organizer()) {
    store.close();
    throw Error(
      "Set the initial organizer password before serving a public origin",
    );
  }
  const cookieFlags =
    "; HttpOnly; SameSite=Strict; Path=/" +
    (address.protocol === "https:" ? "; Secure" : "");
  const cookieName =
    address.protocol === "https:"
      ? "__Host-admission_session"
      : "admission_session";
  function session(req) {
    const token = (req.headers.cookie || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const id = digest(token);
    return db
      .prepare("SELECT 1 FROM sessions WHERE digest=? AND expires>?")
      .get(id, Date.now())
      ? id
      : null;
  }
  function signIn(res) {
    const token = randomBytes(32).toString("hex");
    db.prepare("DELETE FROM sessions WHERE expires<=?").run(Date.now());
    db.prepare("INSERT INTO sessions VALUES(?,?)").run(
      digest(token),
      Date.now() + 12 * 3600000,
    );
    res.setHeader(
      "Set-Cookie",
      cookieName + "=" + token + "; Max-Age=43200" + cookieFlags,
    );
  }
  let failures = 0,
    windowEnd = 0,
    verifying = 0,
    rehearsing = false;
  const handler = async (req, res) => {
    try {
      if (req.headers.host !== address.host) fail(421, "Unexpected host");
      if (req.headers.origin && req.headers.origin !== origin)
        fail(403, "Origin is not allowed");
      const url = new URL(req.url, origin),
        path = url.pathname,
        method = req.method;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
      if (method === "GET" && assets.has(path)) {
        const [file, type] = assets.get(path);
        const data = await readFile(join(root, file));
        res.writeHead(200, { "Content-Type": type });
        res.end(data);
        return;
      }
      if (method === "GET" && path === "/api/session") {
        send(res, 200, {
          configured: !!organizer(),
          authenticated: !!session(req),
        });
        return;
      }
      if (method === "POST" && ["/api/setup", "/api/login"].includes(path)) {
        const body = await jsonBody(req);
        if (Date.now() > windowEnd) {
          failures = 0;
          windowEnd = Date.now() + 60000;
        }
        if (failures >= 12 || verifying >= 4)
          fail(429, "Please wait before trying again");
        verifying++;
        try {
          if (path === "/api/setup") {
            if (!local || organizer()) fail(409, "Organizer setup is closed");
            await createPassword(body.password);
          } else {
            const account = organizer();
            if (!account) fail(401, "Set up the organizer first");
            const candidate = await passwordKey(body.password, account.salt);
            if (
              !timingSafeEqual(candidate, Buffer.from(account.verifier, "hex"))
            ) {
              failures++;
              fail(401, "Incorrect password");
            }
          }
          failures = 0;
          signIn(res);
          send(res, 200, { authenticated: true });
        } finally {
          verifying--;
        }
        return;
      }
      if (method === "POST" && path.startsWith("/api/gate/")) {
        const match = /^Bearer ([a-f0-9]{64})$/.exec(
          req.headers.authorization || "",
        );
        if (!match) fail(401, "Device credential required");
        const action = path.slice("/api/gate/".length);
        if (!["state", "pair", "sync", "finish"].includes(action))
          fail(404, "Unknown gate route");
        send(
          res,
          200,
          store.command("gate", action, {
            credential: digest(match[1]),
            body: await jsonBody(req),
          }),
        );
        return;
      }
      const sid = session(req);
      if (!sid) {
        if (method === "GET" && (path === "/lab" || path === "/lab/")) {
          res.writeHead(303, { Location: "/?view=lab" });
          res.end();
          return;
        }
        fail(401, "Organizer sign-in required");
      }
      if (method === "POST" && req.headers.origin !== origin)
        fail(403, "Same-origin organizer request required");
      if (
        ["/lab", "/lab/", "/app.js", "/style.css", "/runs"].includes(path) ||
        path.startsWith("/samples/") ||
        path.startsWith("/runs/")
      ) {
        await lab(req, res);
        return;
      }
      if (method === "POST" && path === "/api/logout") {
        db.prepare("DELETE FROM sessions WHERE digest=?").run(sid);
        res.setHeader("Set-Cookie", cookieName + "=; Max-Age=0" + cookieFlags);
        send(res, 200, { authenticated: false });
        return;
      }
      if (method === "POST" && path === "/api/rehearsal") {
        await jsonBody(req);
        if (rehearsing) fail(409, "A rehearsal is already running");
        rehearsing = true;
        try {
          send(res, 200, await rehearse());
        } finally {
          rehearsing = false;
        }
        return;
      }
      const m = /^\/api\/events(?:\/([a-f0-9]{32})(?:\/([a-z_]+))?)?$/.exec(
        path,
      );
      if (!m) fail(404, "Unknown route");
      const [, event, op] = m;
      if (method === "GET" && (op === "attendance" || op === "collections")) {
        const rows = store.command("organizer", op, { event });
        const fields =
          op === "collections"
            ? [
                "order_ref",
                "package_ref",
                "desk",
                "status",
                "collected_at",
                "recorded_at",
              ]
            : ["op", "label", "gate", "outcome", "scanned", "received"];
        const csv = [
          fields.join(","),
          ...rows.map((r) =>
            fields
              .map((k) =>
                csvCell(
                  [
                    "scanned",
                    "received",
                    "collected_at",
                    "recorded_at",
                  ].includes(k) && r[k] != null
                    ? new Date(r[k]).toISOString()
                    : r[k],
                ),
              )
              .join(","),
          ),
        ].join("\r\n");
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="' + op + '.csv"',
        });
        res.end(csv);
        return;
      }
      if (method === "GET" && !op) {
        const offset = Number(url.searchParams.get("offset") || 0);
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647)
          fail(422, "Invalid ticket offset");
        send(
          res,
          200,
          store.command("organizer", event ? "detail" : "list", {
            event,
            body: { offset },
          }),
        );
        return;
      }
      if (method === "POST" && (!event || allowedAdmin.has(op))) {
        const key = req.headers["idempotency-key"];
        if (!key) fail(422, "Supply an Idempotency-Key for organizer commands");
        const value = store.command("organizer", event ? op : "create", {
          event,
          body: await jsonBody(req),
          key,
        });
        send(res, 200, value);
        return;
      }
      fail(404, "Unknown event route");
    } catch (e) {
      const status = e instanceof Problem ? e.status : 500;
      if (status === 500) console.error("Admission request failed:", e.message);
      if (!res.headersSent)
        send(res, status, {
          error: status === 500 ? "Request could not be completed" : e.message,
        });
      else res.end();
    }
  };
  const server = tls ? httpsServer(tls, handler) : httpServer(handler);
  server.requestTimeout = 30000;
  server.on("close", () => store.close());
  return server;
}
