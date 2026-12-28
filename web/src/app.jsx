import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Brand } from "./interface.jsx";

const samples = {
  double_entry: ["Double admission", "Two disconnected gates"],
  online: ["Online control", "One ticket, two requests"],
  lost_reply: ["Lost acknowledgement", "Crash after server commit"],
  reversed: ["Reversed reconnect", "Gate A reconnects first"],
  availability: ["Unique tickets", "Wrong-owner arrival"],
};
const policies = {
  local: "Local approval",
  online: "Online approval",
  owner: "Fixed ownership",
};
const readable = (s) => s.replaceAll("_", " ");
async function api(path, init) {
  const res = await fetch(path, init);
  if (!res.ok) {
    let body = await res.json().catch(() => ({}));
    throw new Error(body.error || "Request failed (" + res.status + ")");
  }
  return res.json();
}
async function run(fixture, policy, step_limit) {
  const info = await api("/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fixture, policy, step_limit }),
  });
  return { id: info.id, ...(await api("/runs/" + info.id)) };
}
function Status({ value }) {
  return (
    <span className={"status " + value.toLowerCase()}>
      <i />
      {value === "PASS"
        ? "Passed"
        : value === "FAIL"
          ? "Safety violation"
          : "Incomplete"}
    </span>
  );
}
function Header() {
  return (
    <header className="mast">
      <div className="mast-inner">
        <Brand
          section="Simulation lab"
          href={location.pathname.startsWith("/lab") ? "/lab" : "/"}
        />
        <div className="mast-tools">
          {location.pathname.startsWith("/lab") && (
            <a href="/?view=checks" className="top-link">
              Live admission checks <span aria-hidden="true">↗</span>
            </a>
          )}
        </div>
      </div>
    </header>
  );
}
function Metrics({ s }) {
  return (
    <div className="metrics">
      {[
        ["Gate admissions", s.admissions],
        ["Server claims", s.claims],
        ["Extra admissions", s.extra_admissions],
        ["Pending uploads", s.pending],
      ].map(([label, n]) => (
        <div key={label}>
          <span>{label}</span>
          <strong className={label === "Extra admissions" && n ? "danger" : ""}>
            {n}
          </strong>
        </div>
      ))}
    </div>
  );
}
function Timeline({ report, index, select, playing, setPlaying }) {
  const n = report.trace.length,
    row = report.trace[index];
  if (!row)
    return (
      <section className="panel">
        <h2>Event timeline</h2>
        <p>This fixture contains no events.</p>
      </section>
    );
  const actors = [...report.fixture.devices, null];
  const start = Math.max(0, Math.min(index - 6, n - 16)),
    stop = Math.min(n, start + 16);
  const window = report.trace.slice(start, stop);
  return (
    <section className="panel timeline">
      <div className="panelheading">
        <h2>Event timeline</h2>
        <span className="mono">Tick {row.tick}</span>
      </div>
      <div className="scroll">
        <div
          className="lanes"
          style={{
            "--cols": window.length,
            minWidth: Math.max(370, window.length * 26 + 80),
          }}
        >
          <div className="lane">
            <b>Tick</b>
            {window.map((e, i) => (
              <small key={i}>
                {i === 0 || window[i - 1].tick !== e.tick ? e.tick : ""}
              </small>
            ))}
          </div>
          {actors.map((actor) => (
            <div
              className="lane"
              key={actor === null ? "server" : "device:" + actor}
            >
              <b>{actor === null ? "Server" : "Gate " + actor}</b>
              {window.map((e, i) => {
                const pos = start + i,
                  bad = pos === report.first_violation?.index;
                return (
                  <div
                    className={"cell " + (pos === index ? "selected" : "")}
                    key={i}
                  >
                    {(e.type === "deliver" ? null : e.device) === actor && (
                      <button
                        aria-label={
                          "Event " +
                          (pos + 1) +
                          ", " +
                          (actor ?? "server") +
                          ", " +
                          e.decision
                        }
                        title={readable(e.decision)}
                        className={
                          "dot " +
                          (bad ? "alert" : actor === null ? "server" : "")
                        }
                        onClick={() => select(pos)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="playback">
        <button
          className="play"
          onClick={() => {
            if (index === n - 1) select(0);
            setPlaying(!playing);
          }}
        >
          {playing ? "Ⅱ Pause" : "▶ Play"}
        </button>
        <button
          aria-label="Previous event"
          disabled={!index}
          onClick={() => select(index - 1)}
        >
          ‹
        </button>
        <button
          aria-label="Next event"
          disabled={index === n - 1}
          onClick={() => select(index + 1)}
        >
          ›
        </button>
        <input
          aria-label="Replay position"
          type="range"
          min="0"
          max={n - 1}
          value={index}
          onChange={(e) => select(+e.target.value)}
        />
        <span className="mono">
          {index + 1} / {n}
        </span>
      </div>
    </section>
  );
}
function Detail({ row }) {
  if (!row) return null;
  return (
    <section className="panel inspector">
      <div className="panelheading">
        <h2>Event inspector</h2>
        <span className="mono">
          {row.type === "deliver" ? "Server" : "Gate " + row.device}
        </span>
      </div>
      <h3>{readable(row.decision)}</h3>
      <dl>
        {[
          ["Tick", row.tick],
          ["Operation", row.scan_id || "—"],
          ["Ticket", row.ticket || "—"],
          ["Message", row.outgoing_message || row.message_id || "—"],
          ["Delivery", row.wire_fate || "—"],
        ].map(([k, v]) => (
          <React.Fragment key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </React.Fragment>
        ))}
      </dl>
      <table>
        <caption>State at this event</caption>
        <thead>
          <tr>
            <th>State</th>
            <th>Before</th>
            <th>After</th>
          </tr>
        </thead>
        <tbody>
          {[
            ["Admissions", "admissions"],
            ["Outbox", "outbox"],
            ["Connected", "connected"],
            ["Running", "running"],
            ...(row.ticket ? [["Claim", "claim"]] : []),
          ].map(([label, k]) => (
            <tr key={k}>
              <td>{label}</td>
              <td>{String(row.before[k] ?? "—")}</td>
              <td>{String(row.after[k] ?? "—")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
function EventLog({ report, index, select }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current?.querySelector('[aria-current="true"]');
    if (el && ref.current) {
      const y = el.offsetTop;
      if (
        y < ref.current.scrollTop ||
        y + el.clientHeight > ref.current.scrollTop + ref.current.clientHeight
      )
        ref.current.scrollTop = Math.max(0, y - 50);
    }
  }, [index, report]);
  return (
    <section className="panel">
      <div className="panelheading">
        <h2>Ordered trace</h2>
        <span>{report.trace.length} events</span>
      </div>
      <div className="eventlog" ref={ref}>
        {report.trace.map((e, i) => (
          <button key={i} aria-current={index === i} onClick={() => select(i)}>
            <code>{e.tick}</code>
            <b>{e.type === "deliver" ? "Server" : "Gate " + e.device}</b>
            <span>{readable(e.decision)}</span>
            <code>{e.scan_id || "—"}</code>
          </button>
        ))}
      </div>
    </section>
  );
}
function Comparison({ rows }) {
  return (
    <section className="panel comparison">
      <div className="panelheading">
        <h2>Policy comparison</h2>
      </div>
      <p>
        Each policy uses the same arrivals, connectivity changes, and saved
        faults.
      </p>
      {rows ? (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {[
                  "Policy",
                  "Result",
                  "Admissions",
                  "Extra",
                  "Served by deadline",
                  "Redirects",
                  "Deferrals",
                  "Pending",
                ].map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.policy}>
                  <th>{policies[r.policy]}</th>
                  <td>
                    <Status value={r.status} />
                  </td>
                  {[
                    "admissions",
                    "extra_admissions",
                    "served_by_deadline",
                    "redirects",
                    "deferrals",
                    "pending",
                  ].map((k) => (
                    <td key={k}>{r.summary[k]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>Running policies…</p>
      )}
    </section>
  );
}
function App() {
  const [sample, setSample] = useState("double_entry"),
    [policy, setPolicy] = useState("local"),
    [uploaded, setUploaded] = useState(null);
  const [report, setReport] = useState(null),
    [index, setIndex] = useState(0),
    [playing, setPlaying] = useState(false),
    [tab, setTab] = useState("Replay"),
    [comparison, setComparison] = useState(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const upload = useRef(null);
  useEffect(() => {
    let active = true;
    setPlaying(false);
    setLoading(true);
    setError("");
    setReport(null);
    setComparison(null);
    (async () => {
      const f =
        sample === "custom"
          ? uploaded.fixture
          : await api("/samples/" + sample);
      const r = await run(
        f,
        policy,
        sample === "custom" ? uploaded.step_limit : undefined,
      );
      if (active) {
        setReport(r);
        setIndex(r.first_violation?.index ?? 0);
      }
    })()
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sample, policy, uploaded]);
  useEffect(() => {
    if (!playing || !report) return;
    if (index >= report.trace.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setIndex(index + 1), 650);
    return () => clearTimeout(timer);
  }, [playing, index, report]);
  useEffect(() => {
    if (tab !== "Compare" || !report || comparison) return;
    let active = true;
    Promise.all(
      Object.keys(policies).map((p) =>
        p === report.policy
          ? report
          : run(report.fixture, p, report.step_limit),
      ),
    )
      .then((rows) => {
        if (active) setComparison(rows);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [tab, report, comparison]);
  function select(i) {
    setPlaying(false);
    setIndex(i);
  }
  async function loadFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      setUploaded({
        fixture: data.fixture ?? data,
        step_limit: data.step_limit,
      });
      if (data.policy && policies[data.policy]) setPolicy(data.policy);
      setSample("custom");
    } catch (err) {
      setError(err.message);
    }
    e.target.value = "";
  }
  return (
    <>
      <Header />
      <div className="shell">
        <aside>
          <h2>Scenarios</h2>
          <nav aria-label="Scenarios">
            {Object.entries(samples).map(([key, [name, desc]]) => (
              <button
                key={key}
                aria-pressed={sample === key}
                onClick={() => setSample(key)}
              >
                <i />
                <span>
                  <b>{name}</b>
                  <small>{desc}</small>
                </span>
              </button>
            ))}
            {uploaded && (
              <button
                aria-pressed={sample === "custom"}
                onClick={() => setSample("custom")}
              >
                <i />
                <span>
                  <b>Imported fixture</b>
                  <small>{uploaded.fixture.name || "Custom scenario"}</small>
                </span>
              </button>
            )}
          </nav>
          <button className="upload" onClick={() => upload.current.click()}>
            ↑ &nbsp; Import fixture
          </button>
          <input
            hidden
            ref={upload}
            type="file"
            accept=".json,application/json"
            onChange={loadFile}
          />
          <div className="policy">
            <label htmlFor="policy">Admission policy</label>
            <select
              id="policy"
              value={policy}
              onChange={(e) => setPolicy(e.target.value)}
            >
              {Object.entries(policies).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </aside>
        <main>
          <div className="eyebrow">
            <span className="short-rule" />
            Scenario replay
          </div>
          <div className="title">
            <h1>
              {samples[sample]?.[0] ||
                uploaded?.fixture.name ||
                "Imported fixture"}
            </h1>
            {report && <Status value={report.status} />}
          </div>
          <p className="subtitle">
            {samples[sample]?.[1] || "Imported scenario"} <span>·</span>{" "}
            {policies[policy]}
          </p>
          <div className="toolbar">
            <div className="tabs">
              {["Replay", "Compare"].map((t) => (
                <button
                  className={t === tab ? "active" : ""}
                  aria-pressed={t === tab}
                  key={t}
                  onClick={() => {
                    setPlaying(false);
                    setTab(t);
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
            {report && (
              <div className="downloads">
                <a
                  href={"/runs/" + report.id + "/fixture"}
                  download="fixture.json"
                >
                  ↓ Fixture
                </a>
                <a href={"/runs/" + report.id} download="report.json">
                  ↓ Report
                </a>
              </div>
            )}
          </div>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {loading && <p>Running experiment…</p>}
          {report &&
            (tab === "Compare" ? (
              <Comparison rows={comparison} />
            ) : (
              <>
                <Metrics s={report.summary} />
                {report.first_violation && (
                  <div className="notice">
                    <b>Single-admission rule broken</b>
                    <span>
                      {report.first_violation.ticket} received a second
                      admission at tick {report.first_violation.tick}.
                    </span>
                    <button
                      onClick={() => select(report.first_violation.index)}
                    >
                      Jump to event →
                    </button>
                  </div>
                )}
                <Timeline {...{ report, index, select, playing, setPlaying }} />
                <div className="lower">
                  <EventLog {...{ report, index, select }} />
                  <Detail row={report.trace[index]} />
                </div>
              </>
            ))}
        </main>
      </div>
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
