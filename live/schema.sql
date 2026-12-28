PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS organizers (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), salt TEXT NOT NULL, verifier TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('draft','open','closing','closed')),
    created INTEGER NOT NULL, opened INTEGER, closed INTEGER,
    workflow TEXT NOT NULL DEFAULT 'admissions' CHECK(workflow IN ('admissions','pickup'))
);
CREATE TABLE IF NOT EXISTS gates (
    id TEXT PRIMARY KEY, event TEXT NOT NULL REFERENCES events(id), name TEXT NOT NULL,
    pair_hash TEXT UNIQUE, device_hash TEXT UNIQUE, paired INTEGER, finished INTEGER, last_sync INTEGER,
    UNIQUE(event,name), UNIQUE(event,id)
);
CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY, event TEXT NOT NULL REFERENCES events(id), gate TEXT NOT NULL,
    label TEXT NOT NULL, code TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL UNIQUE, void INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(event,gate) REFERENCES gates(event,id), UNIQUE(event,id)
);
CREATE INDEX IF NOT EXISTS ticket_event ON tickets(event,gate);
CREATE TABLE IF NOT EXISTS receipts (
    event TEXT NOT NULL, op TEXT NOT NULL, gate TEXT NOT NULL, fingerprint TEXT NOT NULL,
    scanned INTEGER NOT NULL, received INTEGER NOT NULL, outcome TEXT NOT NULL,
    PRIMARY KEY(event,op), FOREIGN KEY(event,gate) REFERENCES gates(event,id)
);
CREATE INDEX IF NOT EXISTS receipt_gate ON receipts(event,gate);
CREATE TABLE IF NOT EXISTS claims (
    event TEXT NOT NULL, ticket TEXT NOT NULL, op TEXT NOT NULL, PRIMARY KEY(event,ticket),
    FOREIGN KEY(event,ticket) REFERENCES tickets(event,id), FOREIGN KEY(event,op) REFERENCES receipts(event,op)
);
CREATE TABLE IF NOT EXISTS audit (
    seq INTEGER PRIMARY KEY, event TEXT NOT NULL REFERENCES events(id), action TEXT NOT NULL,
    subject TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS commands (
    id TEXT PRIMARY KEY, action TEXT NOT NULL, payload TEXT NOT NULL, response TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS missing_gates (
    gate TEXT PRIMARY KEY REFERENCES gates(id), reason TEXT NOT NULL, marked INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pickup_orders (
    ticket TEXT PRIMARY KEY, event TEXT NOT NULL, package_ref TEXT NOT NULL,
    UNIQUE(event,package_ref), FOREIGN KEY(event,ticket) REFERENCES tickets(event,id)
);
CREATE VIEW IF NOT EXISTS pickup_report AS
SELECT t.event,t.id,t.label AS order_ref,p.package_ref,g.name AS desk,
       CASE WHEN t.void THEN 'Voided' WHEN c.op IS NOT NULL THEN 'Collected'
            WHEN m.gate IS NOT NULL THEN 'Desk ledger missing'
            WHEN g.finished IS NOT NULL OR e.state='closed' THEN 'Uncollected'
            WHEN e.state='closing' AND g.paired IS NOT NULL THEN 'Awaiting desk reconciliation'
            ELSE 'No recorded collection' END AS status,
       r.scanned AS collected_at,r.received AS recorded_at
FROM pickup_orders p JOIN tickets t ON t.id=p.ticket JOIN events e ON e.id=t.event
JOIN gates g ON g.id=t.gate LEFT JOIN claims c ON c.event=t.event AND c.ticket=t.id
LEFT JOIN receipts r ON r.event=c.event AND r.op=c.op LEFT JOIN missing_gates m ON m.gate=g.id;
