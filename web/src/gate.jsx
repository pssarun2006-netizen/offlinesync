import React, { useState, useEffect, useRef } from "react";
import {
  prepare,
  readStation,
  pair,
  scan,
  confirmCollection,
  pickupStation,
  sync,
  finish,
  replayLedger,
} from "./gate-storage.js";
import Camera from "./camera.jsx";
import { AccessLayout } from "./entry-art.jsx";
import { Glyph } from "./interface.jsx";
export default function Gate() {
  const [state, setState] = useState(null),
    [ready, setReady] = useState(false),
    [pairCode, setPairCode] = useState(""),
    [code, setCode] = useState("");
  const [message, setMessage] = useState(""),
    [result, setResult] = useState(null),
    [camera, setCamera] = useState(false),
    [busy, setBusy] = useState(false),
    [replace, setReplace] = useState(false),
    [confirm, setConfirm] = useState(false);
  const refresh = async () => setState(await readStation());
  async function upload() {
    try {
      await sync();
      setMessage("");
    } catch (e) {
      setMessage(e.message);
    } finally {
      await refresh();
    }
  }
  useEffect(() => {
    let active = true;
    prepare()
      .then((s) => {
        if (active) {
          setState(s);
          setPairCode((current) => current || s.pairing);
          setReady(true);
          if (s.config) upload();
        }
      })
      .catch((e) => setMessage(e.message));
    const timer = setInterval(() => {
      if (active && navigator.onLine) upload();
    }, 12000);
    window.addEventListener("online", upload);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("online", upload);
    };
  }, []);
  async function perform(fn) {
    setBusy(true);
    try {
      await fn();
      setMessage("");
    } catch (e) {
      setMessage(e.message);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  const input = useRef(null);
  async function admit(value) {
    try {
      const r = await scan(value);
      if (r.decision === "ready") setCamera(false);
      setResult(r);
      setCode("");
      await refresh();
      if (navigator.onLine) void upload();
    } catch (e) {
      setMessage(e.message);
    }
    input.current?.focus();
  }
  const d = state?.config;
  if (!d || replace)
    return (
      <AccessLayout gate pickup={pickupStation}>
        <div className="eyebrow">
          <span className="short-rule" />
          Device enrollment
        </div>
        <h1>{pickupStation ? "Pair a pickup desk" : "Pair a gate device"}</h1>
        <p>
          Enter the pairing code from the organizer. Keep this browser profile
          on this device for the entire session.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            perform(async () => {
              await pair(pairCode);
              setReplace(false);
              setResult(null);
            });
          }}
        >
          <label>
            {pickupStation ? "Desk pairing code" : "Gate pairing code"}
            <input
              required
              autoComplete="off"
              placeholder="Enter pairing code"
              autoCapitalize="none"
              spellCheck={false}
              value={pairCode}
              onChange={(e) => setPairCode(e.target.value)}
            />
          </label>
          <button disabled={!ready || busy}>
            Pair device<span aria-hidden="true">→</span>
          </button>
        </form>
        {message && <p role="alert">{message}</p>}
      </AccessLayout>
    );
  const titles = {
    admitted: "Admit",
    ready: "Ready for collection",
    collected: "Collection recorded",
    unknown: pickupStation ? "Order not recognized" : "Ticket not recognized",
    redirect: "Redirect to " + (result?.gate || "assigned gate"),
    used: pickupStation ? "Already collected" : "Already admitted",
  };
  return (
    <main className="workspace gate">
      <div className="eyebrow">{d.event_name}</div>
      <div className="headline">
        <h1>{d.name}</h1>
        <span
          className={"pill " + (d.stopped || d.finished ? "closed" : "open")}
        >
          {d.finished
            ? "Reconciled"
            : d.stopped
              ? pickupStation
                ? "Pickup stopped"
                : "Entry stopped"
              : pickupStation
                ? "Desk open"
                : "Gate open"}
        </span>
      </div>
      <section className="metrics">
        <div>
          <small>
            {pickupStation ? "Local collections" : "Local admissions"}
          </small>
          <strong>{state.total}</strong>
        </div>
        <div>
          <small>Pending uploads</small>
          <strong>{state.pending}</strong>
        </div>
        <div>
          <small>Server exceptions</small>
          <strong>{state.problems}</strong>
        </div>
      </section>
      <div className="station-grid">
        {!d.stopped && !d.finished && (
          <section className="panel scan-panel">
            <div className="panel-head">
              <h2>
                {pickupStation ? "Look up an order" : "Scan admission ticket"}
              </h2>
            </div>
            {result?.decision !== "ready" && (
              <>
                <div className={"viewfinder" + (camera ? " active" : "")}>
                  {camera ? (
                    <Camera
                      onCode={admit}
                      onError={(m) => {
                        setCamera(false);
                        setMessage(m);
                      }}
                    />
                  ) : (
                    <Glyph type="scan" />
                  )}
                  <button
                    className="camera-button"
                    onClick={() => setCamera(!camera)}
                  >
                    {camera ? "Stop camera" : "Start camera"}
                  </button>
                </div>
                <form
                  className="line"
                  onSubmit={(e) => {
                    e.preventDefault();
                    admit(code);
                  }}
                >
                  <label>
                    {pickupStation ? "Pickup code" : "Ticket code"}
                    <input
                      ref={input}
                      required
                      autoComplete="off"
                      placeholder="OSL-…"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                    />
                  </label>
                  <button>
                    {pickupStation ? "Look up order" : "Check ticket"}
                  </button>
                </form>
              </>
            )}
            {result && (
              <div className={"decision " + result.decision} role="status">
                <b>{titles[result.decision]}</b>
                {result.decision === "ready" && (
                  <>
                    <p>
                      {result.order} · Package {result.package}
                    </p>
                    <div className="actions">
                      <button
                        disabled={busy}
                        onClick={() =>
                          perform(async () => {
                            const outcome = await confirmCollection(result);
                            setResult(outcome);
                            if (navigator.onLine) void upload();
                          })
                        }
                      >
                        Confirm handover
                      </button>
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() => setResult(null)}
                      >
                        Cancel lookup
                      </button>
                    </div>
                  </>
                )}
                {(result.decision === "admitted" ||
                  result.decision === "collected") && (
                  <span>Decision saved on this device</span>
                )}
              </div>
            )}
          </section>
        )}
        <section className="panel sync-panel">
          <h2>
            {pickupStation ? "Desk synchronization" : "Gate synchronization"}
          </h2>
          <p>
            {d.lastContact
              ? "Last contact " + new Date(d.lastContact).toLocaleString()
              : "Manifest saved for offline use."}
          </p>
          {!d.finished && (
            <div className="actions">
              <button
                className="secondary"
                onClick={() => perform(sync)}
                disabled={busy}
              >
                Sync now
              </button>
              <button
                className="secondary"
                onClick={() => setConfirm(true)}
                disabled={busy}
              >
                {pickupStation ? "Finish desk" : "Finish gate"}
              </button>
            </div>
          )}
          {confirm && (
            <div className="notice">
              <p>
                Finishing permanently stops new scans on this device and
                reconciles its ledger.
              </p>
              <button
                onClick={() =>
                  perform(async () => {
                    await finish();
                    setConfirm(false);
                  })
                }
              >
                Confirm finish
              </button>{" "}
              <button className="secondary" onClick={() => setConfirm(false)}>
                Cancel
              </button>
            </div>
          )}
          {d.finished && (
            <button
              onClick={() => {
                setPairCode("");
                setReplace(true);
              }}
            >
              {pickupStation
                ? "Pair another pickup session"
                : "Pair another event"}
            </button>
          )}
          {state.total > 0 && (
            <details>
              <summary>Ledger recovery</summary>
              <p>
                After a server restore, resend this device’s saved records with
                their original operation IDs.
              </p>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => perform(replayLedger)}
              >
                Replay saved ledger
              </button>
            </details>
          )}
          {message && (
            <p role="status" className="notice">
              {message}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
