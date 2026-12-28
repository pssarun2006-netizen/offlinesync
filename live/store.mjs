import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { WASI } from "node:wasi";
import { readFile } from "node:fs/promises";

export const digest = (value) =>
  createHash("sha256").update(value).digest("hex");
export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
let compiled;
const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
export async function openStore(filename) {
  compiled ??= WebAssembly.compile(
    await readFile(new URL("./modules/admissions.wasm", import.meta.url)),
  );
  const db = new DatabaseSync(filename);
  let wasm, resultBuffer;
  const statements = new Map();
  function statement(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  const memory = () => Buffer.from(wasm.exports.memory.buffer);
  function string(ptr) {
    const mem = memory();
    const end = mem.indexOf(0, ptr);
    if (end < 0) throw Error("Invalid C++ string");
    return mem.toString("utf8", ptr, end);
  }
  function put(ptr, data) {
    const mem = memory();
    data.copy(mem, ptr);
    mem[ptr + data.length] = 0;
  }
  const wasi = new WASI({
    version: "preview1",
    args: [],
    env: {},
    preopens: {},
    returnOnExit: true,
  });
  try {
    db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;",
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      const version = db.prepare("PRAGMA user_version").get().user_version;
      if (version > 2) throw Error("Database requires a newer release");
      if (version === 1)
        db.exec(
          "ALTER TABLE events ADD COLUMN workflow TEXT NOT NULL DEFAULT 'admissions' CHECK(workflow IN ('admissions','pickup'))",
        );
      db.exec(schema);
      db.exec("PRAGMA user_version=2; COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    wasm = await WebAssembly.instantiate(await compiled, {
      ...wasi.getImportObject(),
      store: {
        query(sql, args) {
          const rows = statement(string(sql)).all(...JSON.parse(string(args)));
          resultBuffer = Buffer.from(JSON.stringify(rows));
          return resultBuffer.length;
        },
        read(ptr) {
          put(ptr, resultBuffer);
        },
        random(ptr, bytes) {
          put(ptr, Buffer.from(randomBytes(bytes).toString("hex")));
        },
        digest(src, dest) {
          put(dest, Buffer.from(digest(string(src))));
        },
      },
    });
    wasi.initialize(wasm);
  } catch (e) {
    db.close();
    throw e;
  }
  function command(
    role,
    action,
    { event = "", body = {}, credential = "", key } = {},
  ) {
    const write = ![
      "list",
      "detail",
      "state",
      "attendance",
      "collections",
    ].includes(action);
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      // Keys belong to one organizer command and its exact semantic payload.
      const payload = JSON.stringify({ event, body });
      if (key) {
        if (!/^[a-f0-9-]{32,36}$/.test(key))
          throw new Problem(422, "Invalid request ID");
        const old = statement("SELECT * FROM commands WHERE id=?").get(key);
        if (old) {
          if (old.action !== action || old.payload !== payload)
            throw new Problem(
              409,
              "Request ID already has a different payload",
            );
          db.exec("COMMIT");
          return JSON.parse(old.response);
        }
      }
      const input = Buffer.from(
        JSON.stringify({
          role,
          action,
          event,
          body,
          credential,
          now: Date.now(),
        }),
      );
      const ptr = wasm.exports.live_alloc(input.length + 1);
      if (!ptr) throw Error("Allocation failed");
      let output;
      try {
        put(ptr, input);
        output = JSON.parse(string(wasm.exports.live_command(ptr)));
      } finally {
        wasm.exports.live_free(ptr);
      }
      if (output.status !== 200) throw new Problem(output.status, output.error);
      if (key)
        statement("INSERT INTO commands VALUES(?,?,?,?)").run(
          key,
          action,
          payload,
          JSON.stringify(output.value),
        );
      db.exec("COMMIT");
      return output.value;
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }
  }
  return {
    db,
    command,
    close() {
      db.close();
    },
  };
}
