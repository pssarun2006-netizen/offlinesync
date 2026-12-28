CREATE TABLE IF NOT EXISTS lab_operations (
    run_id text NOT NULL, scan_id text NOT NULL,
    ticket text NOT NULL, device text NOT NULL,
    outcome text CHECK (outcome IN ('won', 'conflict')),
    PRIMARY KEY (run_id, scan_id)
);
CREATE TABLE IF NOT EXISTS lab_claims (
    run_id text NOT NULL, ticket text NOT NULL, scan_id text NOT NULL,
    PRIMARY KEY (run_id, ticket),
    FOREIGN KEY (run_id, scan_id) REFERENCES lab_operations (run_id, scan_id)
);
