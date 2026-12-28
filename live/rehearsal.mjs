import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { openStore, digest } from "./store.mjs";

export async function rehearse() {
  const dir = await mkdtemp(join(tmpdir(), "admission-rehearsal-"));
  const file = join(dir, "event.sqlite");
  let store = await openStore(file);
  const checks = [];
  try {
    const organizer = (action, event, body = {}) =>
      store.command("organizer", action, { event, body });
    const event = organizer("create", "", { name: "Rehearsal" }).id;
    const a = organizer("add_gate", event, { name: "North" }).id,
      b = organizer("add_gate", event, { name: "South" }).id;
    const pass = organizer("issue", event, {
      gate: a,
      label: "Test ticket",
      quantity: 1,
    }).tickets[0];
    organizer("open", event);
    const keyA = digest(randomBytes(32)),
      keyB = digest(randomBytes(32));
    const gate = (key, action, body = {}) =>
      store.command("gate", action, { credential: key, body });
    const code = organizer("pair_code", event, { gate: a }).code;
    gate(keyA, "pair", { code });
    assert.throws(
      () => gate(keyB, "pair", { code }),
      (e) => e.status === 409,
    );
    gate(keyB, "pair", {
      code: organizer("pair_code", event, { gate: b }).code,
    });
    checks.push("Each gate bound to one device");
    const op = {
      id: randomBytes(16).toString("hex"),
      fingerprint: digest(pass.code),
      scanned: 1000,
    };
    const wrong = gate(keyB, "sync", {
      operations: [{ ...op, id: randomBytes(16).toString("hex") }],
    });
    assert.equal(wrong.results[0].outcome, "wrong_gate");
    checks.push("Wrong gate rejected by the live claim store");
    const original = gate(keyA, "sync", { operations: [op] });
    assert.equal(original.results[0].outcome, "accepted");
    // Discard the successful response, close the database, then redeliver.
    store.close();
    store = await openStore(file);
    assert.deepEqual(
      gate(keyA, "sync", { operations: [op] }).results,
      original.results,
    );
    assert.equal(organizer("detail", event).admitted, 1);
    checks.push(
      "Lost acknowledgement and server restart preserved one admission",
    );
    assert.throws(
      () => gate(keyA, "sync", { operations: [{ ...op, scanned: 2000 }] }),
      (e) => e.status === 409,
    );
    checks.push("Reused operation ID with changed payload rolled back");
    organizer("closing", event);
    assert.throws(
      () => organizer("close", event),
      (e) => e.status === 409,
    );
    gate(keyA, "finish", { count: 1 });
    gate(keyB, "finish", { count: 1 });
    organizer("close", event);
    assert.equal(organizer("detail", event).state, "closed");
    checks.push("Finalization waited for both gate ledgers");
    const run = organizer("create", "", {
      name: "Community pickup",
      workflow: "pickup",
    }).id;
    const desk = organizer("add_gate", run, { name: "Shop counter" }).id;
    const issue = (ref) =>
      organizer("issue", run, {
        gate: desk,
        label: ref,
        package_ref: "Box " + ref,
        quantity: 1,
      }).tickets[0];
    const order = issue("101");
    issue("102");
    organizer("open", run);
    const clerk = digest(randomBytes(32)),
      enrollment = organizer("pair_code", run, { gate: desk }).code;
    assert.throws(
      () => gate(clerk, "pair", { code: enrollment }),
      (e) => e.status === 409,
    );
    gate(clerk, "pair", { code: enrollment, workflow: "pickup" });
    const handover = {
      id: randomBytes(16).toString("hex"),
      fingerprint: digest(order.code),
      scanned: 2000,
    };
    assert.throws(
      () => gate(clerk, "sync", { operations: [handover] }),
      (e) => e.status === 422,
    );
    handover.action = "collect";
    const receipt = gate(clerk, "sync", { operations: [handover] }).results;
    assert.equal(receipt[0].outcome, "accepted");
    store.close();
    store = await openStore(file);
    assert.deepEqual(
      gate(clerk, "sync", { operations: [handover] }).results,
      receipt,
    );
    organizer("closing", run);
    organizer("missing", run, { gate: desk, reason: "Desk offline" });
    organizer("close", run);
    assert.deepEqual(
      organizer("collections", run).map((o) => o.status),
      ["Collected", "Desk ledger missing"],
    );
    gate(clerk, "finish", { count: 1 });
    assert.deepEqual(
      organizer("collections", run).map((o) => o.status),
      ["Collected", "Uncollected"],
    );
    checks.push(
      "Confirmed handovers survived restart and missing desk records reconciled",
    );
    return { status: "PASS", checks };
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}
