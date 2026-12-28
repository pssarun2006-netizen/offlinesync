#include "lab/lab.hpp"
#include "lab/admission.hpp"
#include <algorithm>
#include <set>

namespace lab {
namespace {
struct Device {
    fs::path path;
    std::unique_ptr<DeviceDisk> disk;
    Json saved;
    bool connected = true;
    int epoch = 0;
    Json state() {
        Json s = disk ? disk->snapshot() : saved;
        s.update(Json{{"connected", connected}, {"running", bool(disk)}});
        return s;
    }
};
class Tickets {
    const Json &fixture_;
    std::string policy_;
    TempDir directory_;
    Store &server_;
    std::map<std::string, Device> devices_;
    std::map<std::tuple<std::string, int, std::string>, Json> faults_;
    int budget_;
    Json view(Device &d, const Operation &op) {
        auto view = d.state();
        if (!op.ticket.empty()) {
            view["claim"] = server_.winning_scan(op.ticket);
        }
        return view;
    }
    void schedule(Transition &tr, Tick tick, const std::string &type, const Operation &op, int attempt,
                  int epoch, const std::string &outcome = "") {
        Json data = {{"type", type},     {"device", op.device}, {"ticket", op.ticket},
                     {"scan_id", op.id}, {"attempt", attempt},  {"epoch", epoch}};
        if (!outcome.empty())
            data["outcome"] = outcome;
        tr.future.push_back({tick, std::move(data)});
    }
    void wire(Transition &tr, Tick now, const Operation &op, int attempt, int epoch,
              const std::string &direction, const std::string &outcome = "") {
        auto rule = faults_.find({op.id, attempt, direction});
        auto action = rule == faults_.end() ? "deliver" : rule->second.at("action").get<std::string>();
        int delay = rule == faults_.end() ? 0 : rule->second.value("ticks", 0);
        tr.observation["wire_fate"] = action;
        const auto type = direction == "request" ? "deliver" : "ack";
        const auto id = op.id + "/" + std::to_string(attempt) + "/" + direction;
        tr.observation["outgoing_message"] = id;
        if (action == "drop")
            return;
        schedule(tr, now + (action == "delay" ? delay : 0), type, op, attempt, epoch, outcome);
        tr.future.back().data["message_id"] = id;
        if (action == "copy") {
            auto copy = tr.future.back();
            copy.tick += delay;
            copy.data["copy"] = true;
            tr.future.push_back(std::move(copy));
        }
    }
    void next(Transition &tr, Tick now, Device &device, const Operation &op) {
        auto attempt = device.disk->attempt(op.id);
        if (attempt >= 0 && attempt < budget_)
            schedule(tr, now, "send", op, attempt + 1, device.epoch);
    }
    std::string scan(Transition &tr, Tick now, Device &d, const Operation &op) {
        const bool known = fixture_["tickets"].contains(op.ticket);
        const bool owner = known && fixture_["tickets"][op.ticket] == op.device;
        const auto decision =
            owner_decision(known, policy_ != "owner" || owner, d.disk->used_or_pending(op.ticket));
        if (decision == EntryDecision::unknown)
            return "unknown_ticket";
        if (decision == EntryDecision::redirect) {
            tr.observation["owner"] = fixture_["tickets"][op.ticket];
            return "redirected";
        }
        if (decision == EntryDecision::used)
            return "already_used_or_pending";
        if (!d.connected && policy_ == "online")
            return "deferred";
        bool admit = !d.connected || policy_ == "owner";
        d.disk->record(op, admit, now);
        if (d.connected)
            next(tr, now, d, op);
        if (admit)
            tr.observation["admitted"] = true;
        return admit ? "admitted" : "awaiting_approval";
    }
    std::string dispatch(Transition &tr, const Event &ev, Device &d, const Operation &op) {
        const auto &e = ev.data;
        std::string type = e.at("type");
        if (type == "disconnect" || type == "connect" || type == "restart" || type == "crash") {
            if (type == "crash") {
                if (d.disk) {
                    d.saved = d.disk->snapshot();
                    d.disk.reset();
                    ++d.epoch;
                }
                return "crashed";
            }
            if (type == "restart") {
                d.disk.reset();
                d.disk = std::make_unique<DeviceDisk>(d.path);
                ++d.epoch;
            } else {
                bool connected = type == "connect";
                if (d.connected == connected)
                    return "unchanged";
                ++d.epoch;
                d.connected = connected;
            }
            if (d.connected && d.disk)
                for (const auto &pending : d.disk->pending(op.device))
                    next(tr, ev.tick, d, pending);
            return type == "restart" ? "restarted" : d.connected ? "connected" : "disconnected";
        }
        if (type == "scan")
            return d.disk ? scan(tr, ev.tick, d, op) : "device_down";
        int attempt = e.at("attempt"), epoch = e.at("epoch");
        if (type == "deliver") {
            if (!d.connected)
                return "request_disconnected";
            auto result = server_.claim(op);
            tr.observation["server_outcome"] = result.outcome;
            tr.observation["replayed"] = result.replayed;
            wire(tr, ev.tick, op, attempt, epoch, "reply", result.outcome);
            return result.replayed           ? "stored_outcome"
                   : result.outcome == "won" ? "claim_committed"
                                             : "claim_conflict";
        }
        if (!d.disk || !d.connected || d.epoch != epoch)
            return "inactive_message";
        int current = d.disk->attempt(op.id);
        if (current < 0)
            return "already_settled";
        if (type == "send") {
            if (attempt != current + 1)
                return "superseded";
            d.disk->sent(op.id);
            wire(tr, ev.tick, op, attempt, epoch, "request");
            schedule(tr, ev.tick + 5, "timeout", op, attempt, epoch);
            return "sent";
        }
        if (type == "timeout") {
            if (attempt != current)
                return "superseded";
            next(tr, ev.tick, d, op);
            return attempt < budget_ ? "retry_queued" : "retry_limit";
        }
        std::string outcome = e.at("outcome");
        bool admit = outcome == "won" && !d.disk->admitted(op.id);
        d.disk->settle(op, outcome, admit, ev.tick);
        tr.observation["settled"] = true;
        if (admit)
            tr.observation["admitted"] = true;
        return admit ? "admitted" : outcome == "conflict" ? "conflict_settled" : "acknowledged";
    }

  public:
    Tickets(const Json &fixture, std::string policy, Store &server)
        : fixture_(fixture), policy_(std::move(policy)), server_(server),
          budget_(fixture.value("max_attempts", 3)) {
        for (const std::string name : fixture["devices"]) {
            auto &d = devices_[name];
            d.path = directory_.path / ("device-" + std::to_string(devices_.size()) + ".sqlite");
            d.disk = std::make_unique<DeviceDisk>(d.path);
        }
        for (const auto &f : fixture.value("faults", Json::array()))
            faults_[{f.at("scan_id").get<std::string>(), f.at("attempt").get<int>(),
                     f.at("direction").get<std::string>()}] = f;
    }
    Transition apply(const Event &ev) {
        const auto &e = ev.data;
        Operation op{e.value("scan_id", ""), e.value("ticket", ""), e.at("device")};
        auto &d = devices_.at(op.device);
        Transition tr;
        tr.observation["actor"] = e.at("type") == "deliver" ? "server" : op.device;
        tr.observation["before"] = view(d, op);
        tr.observation["decision"] = dispatch(tr, ev, d, op);
        tr.observation["after"] = view(d, op);
        return tr;
    }
    Json server() { return server_.read_state(); }
    Json pending() {
        Json result = Json::array();
        for (auto &[name, d] : devices_) {
            if (!d.disk)
                d.disk = std::make_unique<DeviceDisk>(d.path);
            for (const auto &op : d.disk->pending(name))
                result.push_back({{"device", name}, {"scan_id", op.id}, {"ticket", op.ticket}});
        }
        return result;
    }
};
} // namespace
Json simulate(const Json &s, const std::string &policy, int limit) {
    MemoryStore server;
    return simulate_with_store(s, policy, limit, server);
}
Json simulate_with_store(const Json &s, const std::string &policy, int limit, Store &store) {
    validate(s);
    check_policy(policy);
    if (limit < 1 || limit > 100000)
        throw std::invalid_argument("Step limit must be 1 to 100000");
    Tickets app(s, policy, store);
    Engine engine;
    for (const auto &e : s["events"])
        engine.schedule({e.at("tick").get<Tick>(), e});
    auto run = engine.run([&](const Event &event) { return app.apply(event); }, limit);
    auto pending = app.pending(), server = app.server();
    auto checks = check_trace(run.trace, s);
    auto &summary = checks["summary"];
    summary.update(Json{{"claims", server["claims"].size()},
                        {"pending", pending.size()},
                        {"conflicts", server["operations"].size() - server["claims"].size()},
                        {"steps", run.trace.size()}});
    bool incomplete = run.limited || !pending.empty();
    return {{"schema_version", 1},
            {"policy", policy},
            {"fixture", s},
            {"step_limit", limit},
            {"status", incomplete                            ? "INCOMPLETE"
                       : checks["first_violation"].is_null() ? "PASS"
                                                             : "FAIL"},
            {"step_limit_reached", run.limited},
            {"complete", !incomplete},
            {"summary", summary},
            {"first_violation", checks["first_violation"]},
            {"admissions", checks["admissions"]},
            {"claims", server["claims"]},
            {"operations", server["operations"]},
            {"pending", pending},
            {"trace", std::move(run.trace)}};
}
Json compare(const Json &s, int limit) {
    Json rows = Json::array();
    for (const auto &p : policies) {
        auto r = simulate(s, p, limit);
        rows.push_back({{"policy", p},
                        {"status", r["status"]},
                        {"summary", r["summary"]},
                        {"first_violation", r["first_violation"]}});
    }
    return rows;
}
} // namespace lab
