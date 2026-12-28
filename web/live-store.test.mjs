import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { openStore, digest } from "../live/store.mjs";
import { rehearse } from "../live/rehearsal.mjs";

test("lab runs the live C++ transaction and recovers a lost acknowledgement", async () => {
  const r = await rehearse();
  assert.equal(r.status, "PASS");
  assert.equal(r.checks.length, 6);
});
test("issuance retries, frozen assignments, missing-device reconciliation and restorable backups", async () => {
  const directory = await mkdtemp(join(tmpdir(), "admissions-db-"));
  let db;
  const secret = digest(randomBytes(32)),
    key = randomBytes(16).toString("hex");
  const maintenance = (args, dir = directory) =>
    execFileSync(
      process.execPath,
      ["--no-warnings", "live/maintenance.mjs", ...args],
      { env: { ...process.env, ADMISSIONS_DATA_DIR: dir }, stdio: "pipe" },
    );
  try {
    db = await openStore(join(directory, "admissions.sqlite"));
    const event = db.command("organizer", "create", {
      body: { name: "Ledger test" },
    }).id;
    const admin = (action, body = {}, key) =>
      db.command("organizer", action, { event, body, key });
    const gate = admin("add_gate", { name: "Door" }).id;
    const body = { gate, label: "Guest", quantity: 2 };
    const issue = admin("issue", body, key);
    assert.deepEqual(admin("issue", body, key), issue);
    assert.throws(
      () => admin("issue", { ...body, quantity: 3 }, key),
      (e) => e.status === 409,
    );
    admin("void", { ticket: issue.tickets[1].id });
    admin("open");
    assert.throws(
      () => admin("issue", body),
      (e) => e.status === 409,
    );
    const station = (action, body) =>
      db.command("gate", action, { credential: secret, body });
    assert.equal(
      station("pair", { code: admin("pair_code", { gate }).code }).tickets
        .length,
      1,
    );
    const file = join(directory, "backup.sqlite");
    maintenance(["backup", file]);
    assert.throws(() => maintenance(["backup", file]));
    const scan = {
      id: randomBytes(16).toString("hex"),
      fingerprint: digest(issue.tickets[0].code),
      scanned: 1234,
    };
    admin("closing");
    assert.throws(
      () => admin("close"),
      (e) => e.status === 409,
    );
    admin("missing", { gate, reason: "Device unavailable at close" });
    admin("close");
    assert.equal(
      admin("detail").gates[0].missing,
      "Device unavailable at close",
    );
    assert.equal(
      station("sync", { operations: [scan] }).results[0].outcome,
      "accepted",
    );
    const conflict = { ...scan, id: randomBytes(16).toString("hex") };
    assert.equal(
      station("sync", { operations: [conflict] }).results[0].outcome,
      "conflict",
    );
    assert.throws(
      () => station("finish", { count: 1 }),
      (e) => e.status === 409,
    );
    station("finish", { count: 2 });
    assert.equal(admin("detail").gates[0].missing, null);
    assert.equal(admin("detail").admitted, 1);
    assert.equal(
      station("sync", { operations: [scan] }).results[0].outcome,
      "accepted",
    );
    db.close();
    db = null;
    const restore = join(directory, "restored");
    maintenance(["restore", file], restore);
    maintenance(["verify"], restore);
    db = await openStore(join(restore, "admissions.sqlite"));
    assert.equal(admin("detail").admitted, 0);
    assert.equal(
      station("sync", { operations: [scan] }).results[0].outcome,
      "accepted",
    );
    assert.equal(admin("detail").admitted, 1);
  } finally {
    db?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
