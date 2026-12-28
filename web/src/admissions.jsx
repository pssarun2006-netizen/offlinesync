import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import QRCode from "qrcode";
import Gate from "./gate.jsx";
import { Brand, Glyph, NetworkState } from "./interface.jsx";
import { AccessLayout, EventCover } from "./entry-art.jsx";

async function api(url, body, options = {}) {
  const headers = { "Content-Type": "application/json" },
    method = body === undefined ? "GET" : "POST";
  let cacheKey;
  if (options.command) {
    cacheKey = "command:" + url + ":" + JSON.stringify(body);
    let key = sessionStorage.getItem(cacheKey);
    if (!key) {
      key = crypto.randomUUID();
      sessionStorage.setItem(cacheKey, key);
    }
    headers["Idempotency-Key"] = key;
  }
  const r = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const v = await r.json();
  if (
    cacheKey &&
    (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 401))
  )
    sessionStorage.removeItem(cacheKey);
  if (!r.ok) {
    if (r.status === 401 && url !== "/api/login")
      window.dispatchEvent(new Event("session-ended"));
    throw Error(v.error || "Request failed");
  }
  return v;
}
const labelState = {
  draft: "Draft",
  open: "Open",
  closing: "Reconciling",
  closed: "Closed",
};
const date = (v) => (v ? new Date(v).toLocaleString() : "—");
function Login({ configured, onDone }) {
  const [pass, setPass] = useState(""),
    [visible, setVisible] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <AccessLayout>
      <div className="eyebrow">
        <span className="short-rule" />
        Organizer access
      </div>
      <h1>{configured ? "Sign in" : "Set up your organizer"}</h1>
      <p>
        {configured
          ? "Sign in to manage event admissions and order pickup."
          : "Create a password to manage event admissions and order pickup."}
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api(configured ? "/api/login" : "/api/setup", {
              password: pass,
            });
            onDone();
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor="organizer-password">Organizer password</label>
        <div className="password-field">
          <input
            id="organizer-password"
            type={visible ? "text" : "password"}
            placeholder={
              configured ? "Enter your password" : "Create a password"
            }
            aria-describedby={configured ? undefined : "password-help"}
            required
            autoComplete={configured ? "current-password" : "new-password"}
            minLength={configured ? 1 : 12}
            value={pass}
            onChange={(e) => setPass(e.target.value)}
          />
          <button
            className="reveal"
            type="button"
            onClick={() => setVisible(!visible)}
            aria-pressed={visible}
            aria-label={visible ? "Hide password" : "Show password"}
          >
            {visible ? "Hide" : "Show"}
          </button>
        </div>
        {!configured && (
          <small className="field-help" id="password-help">
            Use at least 12 characters.
          </small>
        )}
        <button disabled={busy}>
          {busy ? "Please wait…" : configured ? "Sign in" : "Create organizer"}
          <span aria-hidden="true">→</span>
        </button>
      </form>
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
    </AccessLayout>
  );
}
function PrintTickets({ tickets, event, gates, close, pickup }) {
  const [cards, setCards] = useState([]),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all(
      tickets.map(async (t) => ({
        ...t,
        qr: await QRCode.toDataURL(t.code, {
          width: 230,
          margin: 4,
          errorCorrectionLevel: "M",
        }),
      })),
    )
      .then((v) => {
        if (active) setCards(v);
      })
      .catch((e) => setError(e.message));
    return () => {
      active = false;
    };
  }, [tickets]);
  return (
    <section className="print-sheet">
      <div className="panel-head">
        <h2>{pickup ? "Pickup slips" : "Admission tickets"}</h2>
        <div className="actions">
          <button
            disabled={cards.length !== tickets.length}
            onClick={() => window.print()}
          >
            Print or save PDF
          </button>
          <button className="secondary" onClick={close}>
            {pickup ? "Back to pickup" : "Back to event"}
          </button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="ticket-grid">
        {cards.map((t) => (
          <article className="ticket" key={t.id}>
            <div className="ticket-strip">
              <Glyph type="ticket" />
              <strong>{event}</strong>
            </div>
            <h2>{t.label}</h2>
            <span>
              {pickup ? "Collect at " : "Entry at "}
              {gates.find((g) => g.id === t.gate)?.name}
            </span>
            <img
              alt={(pickup ? "Pickup QR for " : "Admission QR for ") + t.label}
              src={t.qr}
            />
            <code>{t.code}</code>
          </article>
        ))}
      </div>
    </section>
  );
}
function Event({ id, back }) {
  const [e, setEvent] = useState(null),
    [offset, setOffset] = useState(0),
    [gateName, setGateName] = useState(""),
    [ticketName, setTicketName] = useState(""),
    [packageRef, setPackageRef] = useState(""),
    [gate, setGate] = useState(""),
    [qty, setQty] = useState(1);
  const [print, setPrint] = useState(null),
    [pair, setPair] = useState(null),
    [confirm, setConfirm] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [missingReason, setMissingReason] = useState("");
  const base = "/api/events/" + id;
  async function load() {
    const data = await api(base + "?offset=" + offset);
    setEvent(data);
    setGate((g) =>
      data.gates.some((x) => x.id === g) ? g : data.gates[0]?.id || "",
    );
  }
  useEffect(() => {
    let active = true;
    const refresh = () =>
      api(base + "?offset=" + offset)
        .then((v) => {
          if (active) {
            setEvent(v);
            setGate((g) =>
              v.gates.some((x) => x.id === g) ? g : v.gates[0]?.id || "",
            );
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    refresh();
    const timer = setInterval(refresh, 12000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id, offset]);
  async function act(action, body, onResult) {
    setBusy(true);
    setError("");
    try {
      const result = await api(base + "/" + action, body, { command: true });
      await load();
      if (onResult) onResult(result);
      setConfirm(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (!e)
    return (
      <main className="workspace">
        <p role="status">{error || "Loading event…"}</p>
        <button onClick={back}>All events</button>
      </main>
    );
  const pickup = e.workflow === "pickup";
  if (print)
    return (
      <main className="workspace">
        <PrintTickets
          tickets={print}
          pickup={pickup}
          event={e.name}
          gates={e.gates}
          close={() => setPrint(null)}
        />
      </main>
    );
  const draft = e.state === "draft";
  const lifecycle = {
    draft: [
      pickup ? "Open pickup" : "Open admissions",
      "open",
      pickup
        ? "Opening freezes the orders and their assigned desks."
        : "Opening freezes the ticket list and gate assignments.",
    ],
    open: [
      pickup ? "Stop pickup" : "Stop entry",
      "closing",
      "Connected stations stop accepting scans. Disconnected stations learn this when they reconnect.",
    ],
    closing: [
      pickup ? "Finalize pickup" : "Finalize event",
      "close",
      "Finish each paired station or record its missing ledger before finalizing.",
    ],
  };
  const next = lifecycle[e.state];
  return (
    <main className="workspace">
      <button className="back" onClick={back}>
        ← All operations
      </button>
      <div className="headline">
        <div>
          <div className="eyebrow">
            {pickup ? "Order pickup" : "Event operations"}
          </div>
          <h1>{e.name}</h1>
        </div>
        <span className={"pill " + e.state}>{labelState[e.state]}</span>
      </div>
      <div className="metrics">
        {[
          [pickup ? "Active orders" : "Active tickets", e.issued],
          [pickup ? "Recorded collections" : "Server admissions", e.admitted],
          [
            pickup ? "Paired desks" : "Paired gates",
            e.gates.filter((g) => g.paired).length + " / " + e.gates.length,
          ],
          ["Sync exceptions", e.exceptions],
        ].map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <div className="actions controls">
        {next && (
          <button
            disabled={busy}
            onClick={() =>
              setConfirm({
                title: next[0],
                text: next[2],
                action: next[1],
                body: {},
              })
            }
          >
            {next[0]}
          </button>
        )}
        <a
          className="button secondary"
          href={base + (pickup ? "/collections" : "/attendance")}
          download
        >
          {pickup ? "Export collection report" : "Export attendance CSV"}
        </a>
        <button
          className="secondary"
          onClick={() => load().catch((err) => setError(err.message))}
        >
          Refresh
        </button>
      </div>
      {e.gates.some((g) => g.missing) && (
        <p className="notice" role="status">
          Totals are incomplete. A station ledger is missing. A recovered device
          can still upload and reconcile.
        </p>
      )}
      {confirm && (
        <section className="notice">
          <strong>{confirm.title}</strong>
          <p>{confirm.text}</p>
          {confirm.action === "missing" && (
            <label>
              Reason the ledger is missing
              <input
                value={missingReason}
                maxLength={250}
                onChange={(x) => setMissingReason(x.target.value)}
              />
            </label>
          )}
          <button
            disabled={
              busy || (confirm.action === "missing" && !missingReason.trim())
            }
            onClick={() =>
              act(
                confirm.action,
                confirm.action === "missing"
                  ? { ...confirm.body, reason: missingReason.trim() }
                  : confirm.body,
              )
            }
          >
            Confirm
          </button>{" "}
          <button className="secondary" onClick={() => setConfirm(null)}>
            Cancel
          </button>
        </section>
      )}
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      <div className="columns">
        <section className="panel">
          <div className="panel-head">
            <h2>{pickup ? "Pickup desks" : "Gates"}</h2>
            <span>{e.gates.length}</span>
          </div>
          {draft && (
            <form
              className="line"
              onSubmit={(x) => {
                x.preventDefault();
                act("add_gate", { name: gateName.trim() }, () =>
                  setGateName(""),
                );
              }}
            >
              <label>
                {pickup ? "Desk name" : "Gate name"}
                <input
                  required
                  maxLength={80}
                  value={gateName}
                  onChange={(x) => setGateName(x.target.value)}
                />
              </label>
              <button disabled={busy}>
                {pickup ? "Add desk" : "Add gate"}
              </button>
            </form>
          )}
          {e.gates.length === 0 && (
            <p>
              {pickup
                ? "Add a pickup desk to register orders."
                : "Add a gate to assign tickets."}
            </p>
          )}
          {e.gates.map((g) => (
            <div className="gate-row" key={g.id}>
              <div>
                <strong>{g.name}</strong>
                <small>
                  {g.missing
                    ? "Missing ledger"
                    : g.finished
                      ? "Reconciled"
                      : g.paired
                        ? "Paired"
                        : "Unpaired"}{" "}
                  · {g.admitted} / {g.issued}{" "}
                  {pickup ? "collected" : "admitted"}
                </small>
                {g.last_sync && <small>Last contact {date(g.last_sync)}</small>}
                {g.missing && <small>{g.missing}</small>}
              </div>
              {e.state === "closing" &&
                g.paired &&
                !g.finished &&
                !g.missing && (
                  <button
                    className="secondary"
                    onClick={() => {
                      setMissingReason("");
                      setConfirm({
                        title: "Record missing ledger",
                        text: "Use this if the device cannot be recovered. The final report will be marked incomplete until it returns.",
                        action: "missing",
                        body: { gate: g.id },
                      });
                    }}
                  >
                    Record missing ledger
                  </button>
                )}
              {e.state === "open" && !g.paired && (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    act("pair_code", { gate: g.id }, (v) =>
                      setPair({ gate: g, code: v.code }),
                    )
                  }
                >
                  Pair {g.name}
                </button>
              )}
            </div>
          ))}
          {pair &&
            !e.gates.find((g) => g.id === pair.gate.id)?.paired &&
            e.state === "open" && (
              <div className="notice">
                <b>{pair.gate.name} pairing code</b>
                <code data-pair-code>{pair.code}</code>
                <small>
                  On the station device, open {location.origin}
                  {pickup ? "/pickup" : "/gate"} and enter this code.
                </small>
              </div>
            )}
        </section>
        <section className="panel">
          <h2>
            {draft
              ? pickup
                ? "Register an order"
                : "Issue tickets"
              : pickup
                ? "Collection ledger"
                : "Admission ledger"}
          </h2>
          {draft ? (
            <form
              onSubmit={(x) => {
                x.preventDefault();
                act(
                  "issue",
                  {
                    label: ticketName.trim(),
                    gate,
                    quantity: pickup ? 1 : Number(qty),
                    ...(pickup && { package_ref: packageRef.trim() }),
                  },
                  (v) => {
                    setPrint(v.tickets);
                    setTicketName("");
                    setPackageRef("");
                  },
                );
              }}
            >
              <label>
                {pickup ? "Order reference" : "Ticket label"}
                <input
                  required
                  value={ticketName}
                  maxLength={100}
                  onChange={(x) => setTicketName(x.target.value)}
                />
              </label>
              {pickup && (
                <label>
                  Package reference
                  <input
                    required
                    maxLength={100}
                    value={packageRef}
                    onChange={(x) => setPackageRef(x.target.value)}
                  />
                </label>
              )}
              <div className="line">
                <label>
                  {pickup ? "Assigned desk" : "Assigned gate"}
                  <select
                    required
                    value={gate}
                    onChange={(x) => setGate(x.target.value)}
                  >
                    {e.gates.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </label>
                {!pickup && (
                  <label>
                    Quantity
                    <input
                      type="number"
                      min="1"
                      max="500"
                      required
                      value={qty}
                      onChange={(x) => setQty(x.target.value)}
                    />
                  </label>
                )}
              </div>
              <button disabled={!gate || busy}>
                {pickup ? "Register order" : "Issue tickets"}
              </button>
            </form>
          ) : (
            <>
              <p>Totals update as stations upload their saved records.</p>
              <dl>
                <dt>Opened</dt>
                <dd>{date(e.opened)}</dd>
                <dt>Finalized</dt>
                <dd>{date(e.closed)}</dd>
              </dl>
            </>
          )}
        </section>
      </div>
      <section className="panel">
        <div className="panel-head">
          <h2>{pickup ? "Orders" : "Issued tickets"}</h2>
          <span>{e.total} total</span>
        </div>
        {e.tickets.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{pickup ? "Order" : "Ticket"}</th>
                  {pickup && <th>Package</th>}
                  <th>{pickup ? "Assigned desk" : "Assigned gate"}</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {e.tickets.map((t) => (
                  <tr key={t.id}>
                    <td>{t.label}</td>
                    {pickup && <td>{t.package_ref}</td>}
                    <td>{e.gates.find((g) => g.id === t.gate)?.name}</td>
                    <td>{pickup ? t.status : t.void ? "Void" : "Issued"}</td>
                    <td>
                      {!t.void && (
                        <button className="link" onClick={() => setPrint([t])}>
                          {pickup ? "Print pickup slip" : "Print ticket"}
                        </button>
                      )}
                      {!t.void && draft && (
                        <button
                          className="link"
                          onClick={() =>
                            setConfirm({
                              title: "Void " + t.label,
                              text: "This code will be excluded from all station manifests.",
                              action: "void",
                              body: { ticket: t.id },
                            })
                          }
                        >
                          Void
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>
            {pickup
              ? "Registered orders and pickup slips will appear here."
              : "Issued tickets will appear here for printing."}
          </p>
        )}
        {e.total > 100 && (
          <div className="actions">
            <button
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 100))}
            >
              Previous
            </button>
            <span>
              {offset + 1}–{Math.min(offset + 100, e.total)}
            </span>
            <button
              disabled={offset + 100 >= e.total}
              onClick={() => setOffset(offset + 100)}
            >
              Next
            </button>
          </div>
        )}
      </section>
      <section className="panel">
        <h2>{pickup ? "Pickup history" : "Event history"}</h2>
        {e.audit.map((a, i) => (
          <div className="audit" key={i}>
            <span>{a.action}</span>
            <span>{a.subject}</span>
            <time>{date(a.at)}</time>
          </div>
        ))}
      </section>
    </main>
  );
}
function Events({ select }) {
  const [events, setEvents] = useState(null),
    [workflow, setWorkflow] = useState("admissions"),
    [name, setName] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/events")
      .then(setEvents)
      .catch((e) => setError(e.message));
  }, []);
  return (
    <main className="workspace">
      <EventCover events={events} />
      <div className="events-grid">
        <section className="panel create-event">
          <h2>Start an operation</h2>
          <form
            className="line"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const r = await api(
                  "/api/events",
                  { name: name.trim(), workflow },
                  { command: true },
                );
                select(r.id);
              } catch (e) {
                setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              Workflow
              <select
                value={workflow}
                onChange={(e) => setWorkflow(e.target.value)}
              >
                <option value="admissions">Event admissions</option>
                <option value="pickup">Order pickup</option>
              </select>
            </label>
            <label>
              {workflow === "pickup" ? "Pickup session name" : "Event name"}
              <input
                required
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button disabled={busy}>
              {workflow === "pickup" ? "Create pickup session" : "Create event"}
            </button>
          </form>
        </section>
        <section className="panel event-list">
          <div className="panel-head">
            <h2>Your operations</h2>
            {events && <span>{events.length}</span>}
          </div>
          {!events && !error && <p role="status">Loading events…</p>}
          {events?.length === 0 && (
            <div className="empty-events">
              <Glyph type="ticket" />
              <strong>No operations yet</strong>
              <p>Choose a workflow to get started.</p>
            </div>
          )}
          {events?.map((e) => (
            <button
              className="event-row"
              key={e.id}
              onClick={() => select(e.id)}
            >
              <span>
                <strong>{e.name}</strong>
                <small>
                  {e.workflow === "pickup"
                    ? `Pickup · ${e.issued} orders · ${e.admitted} collections`
                    : `Admissions · ${e.issued} active tickets · ${e.admitted} admissions`}
                </small>
              </span>
              <span className={"pill " + e.state}>{labelState[e.state]}</span>
            </button>
          ))}
        </section>
      </div>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
function Checks() {
  const [report, setReport] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <main className="workspace checks-page">
      <div className="eyebrow">OfflineSync Lab</div>
      <h1>Live system checks</h1>
      <section className="panel">
        <Glyph type="check" />
        <h2>Admissions and pickup rehearsal</h2>
        <p>
          Exercise both workflows against an isolated database. The rehearsal
          restarts the database after a lost acknowledgement.
        </p>
        <div className="actions">
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                setReport(await api("/api/rehearsal", {}));
              } catch (e) {
                setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Running…" : "Run live checks"}
          </button>
          <a className="button secondary" href="/lab">
            Open simulation lab
          </a>
        </div>
        {error && <p role="alert">{error}</p>}
        {report && (
          <div className="check-results">
            <h3>{report.status}</h3>
            {report.checks.map((s) => (
              <p key={s}>✓ {s}</p>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
function App() {
  const isPickup = location.pathname === "/pickup";
  const isGate = location.pathname === "/gate" || isPickup;
  const [session, setSession] = useState(null),
    [error, setError] = useState(""),
    [url, setUrl] = useState(new URL(location.href));
  function navigate(query) {
    history.pushState({}, "", query ? "/?" + query : "/");
    setUrl(new URL(location.href));
  }
  const load = () =>
    api("/api/session")
      .then((s) => {
        setSession(s);
        if (
          s.authenticated &&
          new URL(location.href).searchParams.get("view") === "lab"
        )
          location.assign("/lab");
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    if (!isGate) load();
    const pop = () => setUrl(new URL(location.href)),
      ended = () => load();
    window.addEventListener("popstate", pop);
    window.addEventListener("session-ended", ended);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("session-ended", ended);
    };
  }, []);
  return (
    <>
      <header className="mast">
        <div className="mast-inner">
          <Brand
            section={
              isPickup ? "Pickup desk" : isGate ? "Gate station" : "Operations"
            }
            href={isGate ? location.pathname : "/"}
          />
          {session?.authenticated && !isGate && (
            <nav className="main-nav" aria-label="Organizer">
              <button
                aria-current={
                  url.searchParams.get("view") !== "checks" ? "page" : undefined
                }
                onClick={() => navigate("")}
              >
                Operations
              </button>
              <button
                aria-current={
                  url.searchParams.get("view") === "checks" ? "page" : undefined
                }
                onClick={() => navigate("view=checks")}
              >
                Live checks
              </button>
              <a href="/lab">Simulation lab</a>
              <a href="/gate">Gate scanner</a>
              <a href="/pickup">Pickup desk</a>
            </nav>
          )}
          <div className="mast-tools">
            <NetworkState />
            {isGate && (
              <a href="/" className="top-link">
                Organizer <span aria-hidden="true">↗</span>
              </a>
            )}
            {!isGate && session?.authenticated && (
              <button
                className="top-link"
                onClick={async () => {
                  try {
                    await api("/api/logout", {});
                    await load();
                  } catch (e) {
                    setError(e.message);
                  }
                }}
              >
                Sign out
              </button>
            )}
          </div>
        </div>
      </header>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {isGate ? (
        <Gate />
      ) : !session ? (
        <main className="workspace">Connecting…</main>
      ) : !session.authenticated ? (
        <Login configured={session.configured} onDone={load} />
      ) : url.searchParams.get("view") === "checks" ? (
        <Checks />
      ) : url.searchParams.has("event") ? (
        <Event
          key={url.searchParams.get("event")}
          id={url.searchParams.get("event")}
          back={() => navigate("")}
        />
      ) : (
        <Events select={(id) => navigate("event=" + id)} />
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
