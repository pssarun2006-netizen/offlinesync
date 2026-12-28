import React, { useEffect, useState } from "react";

export function Brand({ section, href }) {
  return (
    <a className="wordmark" href={href} aria-label={"OfflineSync " + section}>
      <span className="mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <strong>OfflineSync</strong>
      <span className="product">{section}</span>
    </a>
  );
}

export function NetworkState() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return (
    <span
      className={"network-state" + (online ? "" : " disconnected")}
      aria-live="polite"
    >
      <i />
      {online ? "Online" : "Offline"}
    </span>
  );
}

export function Glyph({ type }) {
  return (
    <span className={"glyph glyph-" + type} aria-hidden="true">
      <i />
    </span>
  );
}
