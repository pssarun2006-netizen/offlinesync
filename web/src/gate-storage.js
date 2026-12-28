let database, policy;
export const pickupStation = location.pathname === "/pickup";
export const randomHex = (bytes) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
const request = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
function open() {
  database ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(
      pickupStation ? "offlinesync-pickup" : "offlinesync-gate",
      1,
    );
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore("meta");
      db.createObjectStore("tickets", { keyPath: "fingerprint" });
      const scans = db.createObjectStore("scans", { keyPath: "id" });
      scans.createIndex("ticket", "fingerprint", { unique: true });
      scans.createIndex("status", "status");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return database;
}
async function transact(names, write, fn) {
  const db = await open(),
    tx = db.transaction(
      names,
      write ? "readwrite" : "readonly",
      write ? { durability: "strict" } : undefined,
    );
  const completed = new Promise((ok, fail) => {
    tx.oncomplete = ok;
    tx.onabort = () =>
      fail(tx.error || Error("Device storage transaction aborted"));
    tx.onerror = () => {};
  });
  const stores = Object.fromEntries(
    names.map((name) => [name, tx.objectStore(name)]),
  );
  try {
    const value = await fn(stores);
    await completed;
    return value;
  } catch (e) {
    try {
      tx.abort();
    } catch {}
    await completed.catch(() => {});
    throw e;
  }
}
export async function prepare() {
  if (!window.isSecureContext || !navigator.serviceWorker || !crypto.subtle)
    throw Error(
      "Open the gate using HTTPS or localhost to enable offline scanning.",
    );
  const reg = await navigator.serviceWorker.register("/gate-worker.js");
  const update = reg.installing || reg.waiting;
  if (update && update.state !== "activated")
    await new Promise((resolve, reject) => {
      const changed = () => {
        if (update.state === "activated" || update.state === "redundant") {
          update.removeEventListener("statechange", changed);
          if (update.state === "activated") resolve();
          else
            reject(
              Error(
                "Offline station update failed. Reopen the station while connected.",
              ),
            );
        }
      };
      update.addEventListener("statechange", changed);
      changed();
    });
  await navigator.serviceWorker.ready;
  policy ??= fetch("/assets/gate-policy.wasm").then(async (r) => {
    if (!r.ok) throw Error("Gate policy unavailable");
    return (await WebAssembly.instantiate(await r.arrayBuffer())).instance
      .exports.gate_decision;
  });
  await policy;
  return readStation();
}
export async function readStation() {
  return transact(["meta", "scans"], false, async ({ meta, scans }) => {
    const config = await request(meta.get("station")),
      pairing = await request(meta.get("pairing"));
    const pending = await request(scans.index("status").count("pending")),
      total = await request(scans.count());
    const problems = await request(scans.index("status").count("exception"));
    return { config, pending, total, problems, pairing: pairing?.code || "" };
  });
}
async function api(action, key, body) {
  let r;
  try {
    r = await fetch("/api/gate/" + action, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + key,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw Error("Server unreachable. Saved scans will retry.");
  }
  const result = await r.json();
  if (!r.ok) throw Error(result.error || "Gate request failed");
  return result;
}
export async function pair(code) {
  await prepare();
  await navigator.storage?.persist?.().catch(() => false);
  code = code.trim().toLowerCase();
  const key = await transact(["meta"], true, async ({ meta }) => {
    const current = await request(meta.get("station"));
    if (current && !current.finished)
      throw Error("Finish the current gate before pairing another.");
    const old = await request(meta.get("pairing"));
    const key = old?.key || randomHex(32);
    await request(meta.put({ key, code }, "pairing"));
    return key;
  });
  const workflow = pickupStation ? "pickup" : "admissions";
  const data = await api("pair", key, { code, workflow });
  if ((data.station.workflow || "admissions") !== workflow)
    throw Error("This station belongs to another workflow.");
  await transact(
    ["meta", "tickets", "scans"],
    true,
    async ({ meta, tickets, scans }) => {
      const current = await request(meta.get("station"));
      if (current?.key === key) return;
      if (current && !current.finished)
        throw Error("Another tab already paired this browser.");
      const pending = await request(meta.get("pairing"));
      if (pending?.key !== key)
        throw Error("Pairing changed; reload the gate.");
      await request(tickets.clear());
      await request(scans.clear());
      for (const ticket of data.tickets) tickets.add(ticket);
      meta.put(
        {
          ...data.station,
          key,
          gates: data.gates,
          stopped: data.station.state !== "open",
          finished: !!data.station.finished,
        },
        "station",
      );
      meta.delete("pairing");
    },
  );
}
export async function scan(code) {
  const clean = code.trim();
  if (!/^OSL-[a-f0-9]{32}$/i.test(clean)) return { decision: "unknown" };
  const normalized = "OSL-" + clean.slice(4).toLowerCase();
  const buffer = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(normalized),
  );
  const fingerprint = Array.from(new Uint8Array(buffer), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return applyScan(fingerprint);
}
export function confirmCollection(lookup) {
  if (!pickupStation || lookup?.decision !== "ready")
    throw Error("Look up the order first.");
  return applyScan(lookup.fingerprint, lookup.station);
}
async function applyScan(fingerprint, confirmedStation) {
  const decide = await policy;
  return transact(
    ["meta", "tickets", "scans"],
    true,
    async ({ meta, tickets, scans }) => {
      const d = await request(meta.get("station"));
      if (!d || d.stopped || d.finished)
        throw Error("This station is closed to new scans.");
      if (
        confirmedStation &&
        (d.id !== confirmedStation || d.workflow !== "pickup")
      )
        throw Error("Station changed. Look up the order again.");
      const t = await request(tickets.get(fingerprint)),
        used = await request(scans.index("ticket").getKey(fingerprint));
      const decision = decide(!!t, t?.gate === d.id, used !== undefined);
      if (decision === 1) return { decision: "unknown" };
      if (decision === 2)
        return {
          decision: "redirect",
          gate: d.gates.find((g) => g.id === t.gate)?.name,
        };
      if (decision === 3) return { decision: "used" };
      if (decision !== 0) throw Error("Unrecognized gate decision.");
      if (d.workflow === "pickup" && !confirmedStation)
        return {
          decision: "ready",
          fingerprint,
          station: d.id,
          order: t.order_ref,
          package: t.package_ref,
        };
      const row = {
        id: randomHex(16),
        fingerprint,
        scanned: Date.now(),
        status: "pending",
        ...(confirmedStation ? { action: "collect" } : {}),
      };
      await request(scans.add(row));
      return {
        decision: confirmedStation ? "collected" : "admitted",
        id: row.id,
      };
    },
  );
}
let syncing;
export function sync() {
  if (!syncing)
    syncing = flush().finally(() => {
      syncing = null;
    });
  return syncing;
}
async function flush() {
  const { config } = await readStation();
  if (!config || config.finished) return;
  let d;
  do {
    const batch = await transact(["scans"], false, ({ scans }) =>
      request(scans.index("status").getAll("pending", 200)),
    );
    const result = await api("sync", config.key, {
      operations: batch.map(({ id, fingerprint, scanned, action }) => ({
        id,
        fingerprint,
        scanned,
        action,
      })),
    });
    d = result.station;
    await transact(["meta", "scans"], true, async ({ meta, scans }) => {
      const current = await request(meta.get("station"));
      if (current?.key !== config.key) throw Error("Gate changed during sync.");
      if (result.results.length !== batch.length)
        throw Error("Server returned an incomplete acknowledgement.");
      for (let i = 0; i < batch.length; i++) {
        const receipt = result.results[i];
        if (receipt.id !== batch[i].id)
          throw Error("Receipt did not match the submitted scan.");
        scans.put({
          ...batch[i],
          status: receipt.outcome === "accepted" ? "synced" : "exception",
          outcome: receipt.outcome,
        });
      }
      meta.put(
        {
          ...current,
          state: d.state,
          stopped: current.stopped || d.state !== "open" || !!d.finished,
          finished: !!d.finished,
          lastContact: Date.now(),
        },
        "station",
      );
    });
    if (batch.length < 200) break;
  } while (true);
}
export async function finish() {
  await transact(["meta"], true, async ({ meta }) => {
    const d = await request(meta.get("station"));
    if (!d) throw Error("Pair a gate first");
    meta.put({ ...d, stopped: true }, "station");
  });
  await sync();
  const s = await readStation();
  if (s.pending)
    throw Error("Uploads are still pending. Retry finish after syncing.");
  await api("finish", s.config.key, { count: s.total });
  await transact(["meta"], true, async ({ meta }) => {
    const d = await request(meta.get("station"));
    if (d.key === s.config.key) meta.put({ ...d, finished: true }, "station");
  });
}
export async function replayLedger() {
  if (syncing) await syncing;
  const wasFinished = await transact(
    ["meta", "scans"],
    true,
    async ({ meta, scans }) => {
      const d = await request(meta.get("station"));
      if (!d) throw Error("Pair a gate first.");
      const rows = await request(scans.getAll());
      for (const row of rows) scans.put({ ...row, status: "pending" });
      meta.put({ ...d, finished: false }, "station");
      return d.finished;
    },
  );
  await sync();
  if (wasFinished) await finish();
}
