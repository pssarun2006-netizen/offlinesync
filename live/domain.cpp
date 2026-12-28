#include "lab/admission.hpp"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <string>

// The host binds parameters to its native SQLite connection. Each command runs
// in one transaction. The compiled module owns the admission and lifecycle rules.
extern "C" {
__attribute__((import_module("store"), import_name("query"))) int host_query(const char *, const char *);
__attribute__((import_module("store"), import_name("read"))) void host_read(char *);
__attribute__((import_module("store"), import_name("random"))) void host_random(char *, int);
__attribute__((import_module("store"), import_name("digest"))) void host_digest(const char *, char *);
}
namespace {
using J = nlohmann::json;
using S = std::string;
using Time = std::int64_t;
struct Problem {
    int status;
    S message;
};
void need(bool ok, int status, const S &message) {
    if (!ok)
        throw Problem{status, message};
}
J query(const char *sql, J args = J::array()) {
    auto encoded = args.dump();
    int length = host_query(sql, encoded.c_str());
    if (length < 0)
        throw std::runtime_error("Storage operation failed");
    S data(static_cast<std::size_t>(length) + 1, '\0');
    host_read(data.data());
    return J::parse(data.data(), data.data() + length);
}
J one(const char *sql, J args) {
    auto rows = query(sql, args);
    return rows.empty() ? J(nullptr) : rows.front();
}
S random_id(int bytes = 16) {
    S s(bytes * 2 + 1, '\0');
    host_random(s.data(), bytes);
    s.resize(bytes * 2);
    return s;
}
S digest(const S &text) {
    S s(65, '\0');
    host_digest(text.c_str(), s.data());
    s.resize(64);
    return s;
}
bool hex(const S &s, std::size_t len) {
    return s.size() == len && s.find_first_not_of("0123456789abcdef") == S::npos;
}
S field(const J &input, const char *name, int max) {
    need(input.contains(name) && input[name].is_string(), 422, S("Expected ") + name);
    S s = input[name];
    need(!s.empty() && s.size() <= static_cast<std::size_t>(max) && s.find_first_not_of(' ') != S::npos &&
             std::none_of(s.begin(), s.end(), [](unsigned char c) { return c < 32; }),
         422, S("Invalid ") + name);
    return s;
}
int count(const char *sql, J args) { return one(sql, args).at("n").get<int>(); }
void note(const S &event, const S &action, const S &subject, Time now) {
    query("INSERT INTO audit(event,action,subject,at) VALUES(?,?,?,?)", {event, action, subject, now});
}
J event_row(const S &id) {
    auto e = one("SELECT * FROM events WHERE id=?", {id});
    need(!e.is_null(), 404, "Event not found");
    return e;
}
J gate_row(const S &event, const J &body) {
    auto gate = one("SELECT id,name,device_hash FROM gates WHERE event=? AND id=?",
                    {event, field(body, "gate", 64)});
    need(!gate.is_null(), 404, "Gate not found");
    return gate;
}
J device(const S &credential) {
    need(hex(credential, 64), 401, "Pair this device first");
    auto d =
        one("SELECT g.id,g.name,g.event,g.finished,e.name AS event_name,e.state,e.workflow,m.reason AS "
            "missing FROM gates "
            "g JOIN events e ON e.id=g.event LEFT JOIN missing_gates m ON m.gate=g.id WHERE device_hash=?",
            {credential});
    need(!d.is_null(), 401, "Unknown gate device");
    return d;
}
J manifest(const J &d) {
    auto tickets =
        d["workflow"] == "pickup"
            ? query("SELECT t.fingerprint,t.gate,CASE WHEN t.gate=? THEN t.label END AS order_ref,"
                    "CASE WHEN t.gate=? THEN p.package_ref END AS package_ref FROM tickets t JOIN "
                    "pickup_orders p "
                    "ON p.ticket=t.id WHERE t.event=? AND t.void=0 ORDER BY t.id",
                    {d["id"], d["id"], d["event"]})
            : query("SELECT fingerprint,gate FROM tickets WHERE event=? AND void=0 ORDER BY id",
                    {d["event"]});
    return {{"station", d},
            {"gates", query("SELECT id,name FROM gates WHERE event=? ORDER BY name", {d["event"]})},
            {"tickets", tickets}};
}
J details(const S &id, const J &body) {
    auto event = event_row(id);
    int offset = body.value("offset", 0);
    need(offset >= 0, 422, "Invalid ticket offset");
    event["gates"] =
        query("SELECT g.id,g.name,g.paired,g.finished,g.last_sync,m.reason AS missing,(SELECT COUNT(*) "
              "FROM tickets t WHERE t.gate=g.id AND t.void=0) AS issued,(SELECT COUNT(*) FROM receipts r "
              "WHERE r.event=g.event AND r.gate=g.id AND r.outcome='accepted') AS admitted FROM gates g "
              "LEFT JOIN missing_gates m ON m.gate=g.id WHERE g.event=? ORDER BY g.rowid",
              {id});
    event["tickets"] = query(
        "SELECT t.id,t.label,t.gate,t.code,t.void,p.package_ref,p.status FROM tickets t "
        "LEFT JOIN pickup_report p ON p.id=t.id WHERE t.event=? ORDER BY t.rowid DESC LIMIT 100 OFFSET ?",
        {id, offset});
    event["total"] = count("SELECT COUNT(*) AS n FROM tickets WHERE event=?", {id});
    event["issued"] = count("SELECT COUNT(*) AS n FROM tickets WHERE event=? AND void=0", {id});
    event["admitted"] = count("SELECT COUNT(*) AS n FROM claims WHERE event=?", {id});
    event["exceptions"] =
        count("SELECT COUNT(*) AS n FROM receipts WHERE event=? AND outcome!='accepted'", {id});
    event["audit"] =
        query("SELECT action,subject,at FROM audit WHERE event=? ORDER BY seq DESC LIMIT 30", {id});
    return event;
}
J admin(const S &action, const S &eid, const J &b, Time now) {
    if (action == "list")
        return query(
            "SELECT e.*,(SELECT COUNT(*) FROM tickets t WHERE t.event=e.id AND void=0) AS issued,(SELECT "
            "COUNT(*) FROM claims c WHERE c.event=e.id) AS admitted FROM events e ORDER BY e.rowid DESC");
    if (action == "create") {
        S id = random_id(), name = field(b, "name", 120);
        S workflow = b.value("workflow", S("admissions"));
        need(workflow == "admissions" || workflow == "pickup", 422, "Unknown workflow");
        query("INSERT INTO events(id,name,state,created,workflow) VALUES(?,?,'draft',?,?)",
              {id, name, now, workflow});
        note(id, workflow == "pickup" ? "Pickup session created" : "Event created", name, now);
        return {{"id", id}};
    }
    if (action == "detail")
        return details(eid, b);
    auto event = event_row(eid);
    S state = event["state"];
    bool pickup = event["workflow"] == "pickup";
    if (action == "collections") {
        need(pickup, 409, "Select an order pickup session");
        return query("SELECT order_ref,package_ref,desk,status,collected_at,recorded_at FROM pickup_report "
                     "WHERE event=? ORDER BY desk,order_ref",
                     {eid});
    }
    if (action == "attendance")
        return query("SELECT r.op,t.label,g.name AS gate,r.outcome,r.scanned,r.received FROM receipts r "
                     "JOIN gates g ON g.id=r.gate LEFT JOIN tickets t ON t.event=r.event AND "
                     "t.fingerprint=r.fingerprint WHERE r.event=? ORDER BY r.rowid",
                     {eid});
    if (action == "add_gate" || action == "issue" || action == "void" || action == "open")
        need(state == "draft", 409, "Orders or tickets and station assignments are frozen after opening");
    if (action == "add_gate") {
        S name = field(b, "name", 80), id = random_id();
        need(one("SELECT id FROM gates WHERE event=? AND name=?", {eid, name}).is_null(), 409,
             pickup ? "Desk name already exists" : "Gate name already exists");
        query("INSERT INTO gates(id,event,name) VALUES(?,?,?)", {id, eid, name});
        note(eid, pickup ? "Pickup desk created" : "Gate created", name, now);
        return {{"id", id}};
    }
    if (action == "issue") {
        auto g = gate_row(eid, b);
        S label = field(b, "label", 100);
        need(b.contains("quantity") && b["quantity"].is_number_integer() && b["quantity"] >= 1 &&
                 b["quantity"] <= 500,
             422, "Issue between 1 and 500 tickets at a time");
        int n = b["quantity"];
        S package;
        if (pickup) {
            need(n == 1, 422, "Register each order with its own package reference");
            package = field(b, "package_ref", 100);
            need(one("SELECT id FROM tickets WHERE event=? AND label=?", {eid, label}).is_null(), 409,
                 "Order reference already exists");
            need(one("SELECT ticket FROM pickup_orders WHERE event=? AND package_ref=?", {eid, package})
                     .is_null(),
                 409, "Package reference already exists");
        }
        J issued = J::array();
        for (int i = 0; i < n; ++i) {
            S id = random_id(), code = "OSL-" + random_id(16),
              title = n == 1 ? label : label + " " + std::to_string(i + 1);
            query("INSERT INTO tickets(id,event,gate,label,code,fingerprint) VALUES(?,?,?,?,?,?)",
                  {id, eid, g["id"], title, code, digest(code)});
            if (pickup)
                query("INSERT INTO pickup_orders(ticket,event,package_ref) VALUES(?,?,?)",
                      {id, eid, package});
            issued.push_back({{"id", id}, {"label", title}, {"code", code}, {"gate", g["id"]}});
        }
        note(eid, pickup ? "Order registered" : "Tickets issued",
             pickup ? label : std::to_string(n) + " at " + g["name"].get<S>(), now);
        return {{"tickets", issued}};
    }
    if (action == "void") {
        S id = field(b, "ticket", 64);
        need(!one("SELECT id FROM tickets WHERE event=? AND id=? AND void=0", {eid, id}).is_null(), 404,
             "Active ticket not found");
        query("UPDATE tickets SET void=1 WHERE event=? AND id=?", {eid, id});
        note(eid, pickup ? "Order voided" : "Ticket voided", id, now);
        return {{"void", true}};
    }
    if (action == "pair_code") {
        need(state == "open", 409,
             pickup ? "Open pickup before pairing desks" : "Open admissions before pairing devices");
        auto g = gate_row(eid, b);
        need(g["device_hash"].is_null(), 409, "This station already has an enrolled device");
        S code = random_id(10);
        query("UPDATE gates SET pair_hash=? WHERE id=?", {digest(code), g["id"]});
        note(eid, "Pairing code issued", g["name"], now);
        return {{"code", code}};
    }
    if (action == "missing") {
        need(state == "closing", 409, "Stop entry before marking a missing ledger");
        auto g = gate_row(eid, b);
        S reason = field(b, "reason", 250);
        need(!g["device_hash"].is_null() &&
                 one("SELECT finished FROM gates WHERE id=?", {g["id"]})["finished"].is_null(),
             409, "Only an unreconciled paired gate can be marked missing");
        query("INSERT INTO missing_gates(gate,reason,marked) VALUES(?,?,?) ON CONFLICT(gate) DO UPDATE SET "
              "reason=excluded.reason,marked=excluded.marked",
              {g["id"], reason, now});
        note(eid, "Missing ledger recorded", g["name"].get<S>() + ": " + reason, now);
        return {{"missing", true}};
    }
    if (action == "open") {
        need(count("SELECT COUNT(*) AS n FROM tickets WHERE event=? AND void=0", {eid}) > 0, 409,
             pickup ? "Register at least one active order first"
                    : "Issue at least one active ticket first");
        query("UPDATE events SET state='open',opened=? WHERE id=?", {now, eid});
    } else if (action == "closing") {
        need(state == "open", 409, "Only an open event can stop entry");
        query("UPDATE events SET state='closing' WHERE id=?", {eid});
    } else if (action == "close") {
        need(state == "closing", 409, "Stop entry before finalizing");
        need(count("SELECT COUNT(*) AS n FROM gates g LEFT JOIN missing_gates m ON m.gate=g.id WHERE "
                   "g.event=? AND g.device_hash IS NOT NULL AND g.finished IS NULL AND m.gate IS NULL",
                   {eid}) == 0,
             409,
             pickup ? "Each paired desk must sync and finish first"
                    : "Each paired gate must sync and finish first");
        query("UPDATE events SET state='closed',closed=? WHERE id=?", {now, eid});
    } else
        throw Problem{404, "Unknown organizer command"};
    note(eid,
         pickup                ? (action == "open"      ? "Pickup opened"
                                  : action == "closing" ? "Collection stopping"
                                                        : "Pickup finalized")
         : action == "open"    ? "Admissions opened"
         : action == "closing" ? "Entry stopping"
                               : "Event finalized",
         event["name"], now);
    return event_row(eid);
}
J station(const S &action, const S &credential, const J &b, Time now) {
    if (action == "pair") {
        need(hex(credential, 64), 401, "Device credential required");
        S code = field(b, "code", 20);
        auto g = one("SELECT g.id,g.event,g.device_hash,e.state,e.workflow FROM gates g JOIN events e ON "
                     "e.id=g.event "
                     "WHERE g.pair_hash=?",
                     {digest(code)});
        need(!g.is_null(), 403, "Pairing code is invalid");
        need(g["workflow"] == b.value("workflow", S("admissions")), 409,
             g["workflow"] == "pickup" ? "Open the pickup desk at /pickup to pair this code"
                                       : "Open the admission gate at /gate to pair this code");
        if (!g["device_hash"].is_null()) {
            need(g["device_hash"] == credential, 409, "This gate is already paired");
        } else {
            need(g["state"] == "open", 409, "Event is not accepting new gate devices");
            need(one("SELECT id FROM gates WHERE device_hash=?", {credential}).is_null(), 409,
                 "Device is already paired");
            query("UPDATE gates SET device_hash=?,paired=? WHERE id=?", {credential, now, g["id"]});
            note(g["event"], "Device paired", g["id"], now);
        }
        return manifest(device(credential));
    }
    auto d = device(credential);
    const S eid = d["event"], gate = d["id"];
    if (action == "state")
        return d;
    if (action == "sync") {
        need(b.contains("operations") && b["operations"].is_array() && b["operations"].size() <= 200, 422,
             "Expected at most 200 operations");
        J results = J::array();
        for (const auto &op : b["operations"]) {
            need(d["workflow"] == "pickup" ? op.value("action", S()) == "collect" : !op.contains("action"),
                 422, "Operation must match the enrolled workflow");
            S id = field(op, "id", 64), fp = field(op, "fingerprint", 64);
            need(hex(id, 32) && hex(fp, 64) && op.contains("scanned") &&
                     op["scanned"].is_number_integer() && op["scanned"] >= 0 &&
                     op["scanned"] <= 8640000000000000LL,
                 422, "Invalid scan payload");
            auto old = one("SELECT gate,fingerprint,scanned,outcome FROM receipts WHERE event=? AND op=?",
                           {eid, id});
            if (!old.is_null()) {
                need(old["gate"] == gate && old["fingerprint"] == fp && old["scanned"] == op["scanned"],
                     409, "Scan ID payload mismatch");
                results.push_back({{"id", id}, {"outcome", old["outcome"]}});
                continue;
            }
            need(d["finished"].is_null() && (d["state"] != "closed" || !d["missing"].is_null()), 409,
                 "Gate has finished admitting");
            auto t =
                one("SELECT t.id,t.gate,c.op AS winner FROM tickets t LEFT JOIN claims c ON "
                    "c.event=t.event AND c.ticket=t.id WHERE t.event=? AND t.fingerprint=? AND t.void=0",
                    {eid, fp});
            auto choice = lab::owner_decision(!t.is_null(), !t.is_null() && t["gate"] == gate,
                                              !t.is_null() && !t["winner"].is_null());
            S outcome;
            switch (choice) {
            case lab::EntryDecision::admit:
                outcome = "accepted";
                break;
            case lab::EntryDecision::unknown:
                outcome = "unknown";
                break;
            case lab::EntryDecision::redirect:
                outcome = "wrong_gate";
                break;
            case lab::EntryDecision::used:
                outcome = "conflict";
                break;
            }
            query("INSERT INTO receipts(event,op,gate,fingerprint,scanned,received,outcome) "
                  "VALUES(?,?,?,?,?,?,?)",
                  {eid, id, gate, fp, op["scanned"], now, outcome});
            if (choice == lab::EntryDecision::admit)
                query("INSERT INTO claims(event,ticket,op) VALUES(?,?,?)", {eid, t["id"], id});
            results.push_back({{"id", id}, {"outcome", outcome}});
        }
        query("UPDATE gates SET last_sync=? WHERE id=?", {now, gate});
        return {{"results", results}, {"station", d}};
    }
    if (action == "finish") {
        need(b.contains("count") && b["count"].is_number_integer(), 422, "Expected device ledger count");
        need(b["count"] ==
                 count("SELECT COUNT(*) AS n FROM receipts WHERE event=? AND gate=?", {eid, gate}),
             409, "Gate ledger and server receipt counts differ");
        if (d["finished"].is_null()) {
            query("UPDATE gates SET finished=?,last_sync=? WHERE id=?", {now, now, gate});
            query("DELETE FROM missing_gates WHERE gate=?", {gate});
            note(eid, d["workflow"] == "pickup" ? "Desk reconciled" : "Gate reconciled", d["name"], now);
        }
        return device(credential);
    }
    throw Problem{404, "Unknown gate command"};
}
S response;
} // namespace
extern "C" void *live_alloc(int size) { return std::malloc(static_cast<std::size_t>(size)); }
extern "C" void live_free(void *p) { std::free(p); }
extern "C" const char *live_command(const char *request) {
    try {
        auto q = J::parse(request);
        S action = q.at("action");
        auto body = q.value("body", J::object());
        need(body.is_object(), 422, "Expected a JSON object");
        auto now = q.at("now").get<Time>();
        J value;
        if (q.at("role") == "gate")
            value = station(action, q.at("credential"), body, now);
        else
            value = admin(action, q.value("event", ""), body, now);
        response = J{{"status", 200}, {"value", value}}.dump();
    } catch (const Problem &p) {
        response = J{{"status", p.status}, {"error", p.message}}.dump();
    } catch (const J::exception &) {
        response = R"({"status":422,"error":"Invalid request fields"})";
    } catch (const std::exception &) {
        response = R"({"status":500,"error":"Storage operation failed"})";
    }
    return response.c_str();
}
