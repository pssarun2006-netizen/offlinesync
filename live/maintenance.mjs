import { DatabaseSync, backup } from "node:sqlite";
import { scrypt as derive, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { mkdir, rm, link, open } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { dataDirectory } from "./config.mjs";

const [action, arg] = process.argv.slice(2);
const database = join(dataDirectory(), "admissions.sqlite");
function check(db) {
  if (
    db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" ||
    db.prepare("PRAGMA foreign_key_check").all().length
  )
    throw Error("Database integrity check failed");
  if (
    ![1, 2].includes(db.prepare("PRAGMA user_version").get().user_version) ||
    !db.prepare("SELECT name FROM sqlite_master WHERE name='receipts'").get()
  )
    throw Error("Expected an OfflineSync Admissions database");
}
async function snapshot(source, dest) {
  const db = new DatabaseSync(source, { readOnly: true }),
    tmp = dest + "." + randomBytes(12).toString("hex") + ".tmp";
  try {
    check(db);
    await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
    const handle = await open(tmp, "wx", 0o600);
    await handle.close();
    await backup(db, tmp);
    const copy = new DatabaseSync(tmp, { readOnly: true });
    try {
      check(copy);
    } finally {
      copy.close();
    }
    // Atomic create-only publication keeps an existing database or backup intact.
    await link(tmp, dest);
    console.log("Verified database written to " + dest);
  } finally {
    db.close();
    await rm(tmp, { force: true });
  }
}
try {
  if (action === "backup" && arg) await snapshot(database, resolve(arg));
  else if (action === "restore" && arg) await snapshot(resolve(arg), database);
  else if (action === "verify") {
    const db = new DatabaseSync(arg ? resolve(arg) : database, {
      readOnly: true,
    });
    try {
      check(db);
      console.log("Database integrity and foreign keys verified");
    } finally {
      db.close();
    }
  } else if (action === "reset-password") {
    const value = process.env.ADMISSIONS_NEW_PASSWORD;
    if (!value || value.length < 12 || Buffer.byteLength(value) > 512)
      throw Error(
        "Set ADMISSIONS_NEW_PASSWORD to a new password of at least 12 characters",
      );
    const db = new DatabaseSync(database);
    try {
      check(db);
      const salt = randomBytes(16).toString("hex");
      const key = await promisify(derive)(value, salt, 64, {
        N: 32768,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024,
      });
      db.exec("BEGIN IMMEDIATE");
      db.prepare("INSERT OR REPLACE INTO organizers VALUES(1,?,?)").run(
        salt,
        key.toString("hex"),
      );
      db.exec("DELETE FROM sessions; COMMIT");
      console.log("Organizer password reset and sessions invalidated");
    } finally {
      db.close();
    }
  } else
    throw Error(
      "Usage: maintenance.mjs backup <new-file> | verify [file] | restore <backup> | reset-password",
    );
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
