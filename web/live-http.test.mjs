import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer as reservePort } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { createAdmissions } from "../live/http.mjs";

test("organizer sessions, origin checks and device authorization protect live records", async () => {
  const folder = await mkdtemp(join(tmpdir(), "offlinesync-access-"));
  const reservation = reservePort();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port,
    origin = "http://127.0.0.1:" + port;
  await new Promise((r) => reservation.close(r));
  const server = await createAdmissions({ directory: folder, origin });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const password = randomBytes(24).toString("hex");
  let cookie = "";
  const call = (route, body, overrides = {}) =>
    fetch(origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: cookie,
        ...overrides,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    assert.equal((await call("/api/events")).status, 401);
    assert.equal((await call("/api/setup", { password: "short" })).status, 422);
    const setup = await call("/api/setup", { password });
    assert.equal(setup.status, 200);
    cookie = setup.headers.get("set-cookie").split(";")[0];
    assert.equal((await call("/api/setup", { password })).status, 409);
    assert.equal(
      (
        await call(
          "/api/events",
          { name: "Show" },
          { Origin: "https://unrelated.invalid" },
        )
      ).status,
      403,
    );
    assert.equal((await call("/api/events", { name: "Show" })).status, 422);
    const key = { "Idempotency-Key": randomUUID() };
    const create = await call("/api/events", { name: "Show" }, key);
    assert.equal(create.status, 200);
    const { id } = await create.json();
    const retry = await call("/api/events", { name: "Show" }, key);
    assert.deepEqual(await retry.json(), { id });
    assert.equal(
      (await call("/api/events", { name: "Changed" }, key)).status,
      409,
    );
    assert.equal((await (await call("/api/events")).json()).length, 1);
    assert.equal((await call("/api/gate/state", {})).status, 401);
    assert.equal(
      (
        await call(
          "/api/gate/state",
          {},
          { Authorization: "Bearer " + randomBytes(32).toString("hex") },
        )
      ).status,
      401,
    );
    assert.equal(
      (await call("/api/rehearsal", {}, { Cookie: "" })).status,
      401,
    );
    assert.equal(
      (
        await call("/api/events/" + id + "/attendance", undefined, {
          Cookie: "",
        })
      ).status,
      401,
    );
    assert.equal((await call("/api/logout", {})).status, 200);
    assert.equal((await call("/api/events")).status, 401);
    assert.equal((await call("/api/login", { password: "wrong" })).status, 401);
    assert.equal((await call("/api/login", { password })).status, 200);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(folder, { recursive: true, force: true });
  }
});
