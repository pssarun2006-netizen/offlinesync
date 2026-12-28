import { test } from "node:test";
import assert from "node:assert/strict";
const base = process.env.LAB_URL || "http://127.0.0.1:8080";
const post = (body) =>
  fetch(base + "/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
test("samples, canonical reports, fixture replay and limits", async () => {
  const fixture = await (await fetch(base + "/samples/double_entry")).json();
  const created = await post({ fixture, policy: "local" });
  assert.equal(created.status, 201);
  const info = await created.json();
  assert.equal(info.first_violation.tick, 20);
  const report = await (await fetch(base + "/runs/" + info.id)).json();
  assert.equal(report.claims["T-42"], "b1");
  const saved = await (
    await fetch(base + "/runs/" + info.id + "/fixture")
  ).json();
  const replay = await (await post(saved)).json();
  const repeated = await (await fetch(base + "/runs/" + replay.id)).json();
  assert.deepEqual(repeated, report);
  assert.equal(
    (await (await post({ fixture, step_limit: 1 })).json()).status,
    "INCOMPLETE",
  );
});
test("invalid scenarios, bad policy and unknown runs", async () => {
  assert.equal((await post({ fixture: {} })).status, 422);
  const fixture = await (await fetch(base + "/samples/online")).json();
  assert.equal((await post({ fixture, policy: "missing" })).status, 422);
  assert.equal((await post({ fixture, step_limit: 1.5 })).status, 422);
  assert.equal((await fetch(base + "/runs/0-0")).status, 404);
});
