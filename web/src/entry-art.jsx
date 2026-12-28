import React from "react";
import concourse from "./media/concourse.webp";
import { Glyph } from "./interface.jsx";

export function EntryArt({ gate = false, pickup = false }) {
  return (
    <div className="entry-art">
      <img src={concourse} alt="" fetchPriority="high" />
      <div className="art-title" aria-hidden="true">
        {gate ? (
          <>
            {pickup ? "Pickup" : "Gate"}
            <br />
            {pickup ? "desk" : "station"}
            <span>.</span>
          </>
        ) : (
          <>
            Field
            <br />
            operations<span>.</span>
          </>
        )}
      </div>
    </div>
  );
}

export function AccessLayout({ gate = false, pickup = false, children }) {
  return (
    <main className={"access-layout" + (gate ? " pair-layout" : "")}>
      <EntryArt gate={gate} pickup={pickup} />
      <div className="access-body">
        <div className="auth">{children}</div>
        <a className="access-switch" href={gate ? "/" : "/gate"}>
          <Glyph type={gate ? "workspace" : "scan"} />
          <span>
            <small>{gate ? "Managing an event?" : "Working at a gate?"}</small>
            <b>{gate ? "Open organizer console" : "Open gate scanner"}</b>
          </span>
          <span className="switch-arrow" aria-hidden="true">
            ↗
          </span>
        </a>
        {!gate && (
          <a className="access-switch" href="/pickup">
            <Glyph type="ticket" />
            <span>
              <small>Handing out orders?</small>
              <b>Open pickup desk</b>
            </span>
            <span className="switch-arrow" aria-hidden="true">
              ↗
            </span>
          </a>
        )}
      </div>
    </main>
  );
}
export function EventCover({ events }) {
  return (
    <div className="event-cover">
      <div>
        <div className="eyebrow">Organizer workspace</div>
        <h1>Operations</h1>
        {events && (
          <p>
            {events.length} {events.length === 1 ? "session" : "sessions"}{" "}
            <span> / </span> {events.filter((e) => e.state === "open").length}{" "}
            open
          </p>
        )}
      </div>
      <img src={concourse} alt="" />
    </div>
  );
}
