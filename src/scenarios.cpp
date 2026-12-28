#include "lab/lab.hpp"
#include <algorithm>
#include <fstream>
#include <random>
#include <set>

namespace lab {
namespace {
void require(bool ok, const std::string &msg) {
    if (!ok)
        throw std::invalid_argument(msg);
}
bool identifier(const Json &j) {
    if (!j.is_string())
        return false;
    const auto &s = j.get_ref<const std::string &>();
    return !s.empty() && s.size() <= 80 && std::all_of(s.begin(), s.end(), [](unsigned char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' ||
               c == '-';
    });
}
bool integer(const Json &j, int min, int max) { return j.is_number_integer() && j >= min && j <= max; }
void keys(const Json &value, const std::set<std::string> &allowed) {
    require(value.is_object(), "Expected an object");
    for (const auto &[key, v] : value.items())
        require(allowed.contains(key), "Unknown field: " + key);
}
} // namespace
Json read_json(const fs::path &path) {
    std::ifstream file(path, std::ios::binary);
    if (!file)
        throw std::runtime_error("Cannot open " + path.string());
    return Json::parse(file);
}
void write_json(const fs::path &path, const Json &data) {
    if (path.has_parent_path())
        fs::create_directories(path.parent_path());
    std::ofstream file(path, std::ios::binary);
    file.exceptions(std::ios::badbit | std::ios::failbit);
    file << data.dump(2) << '\n';
}
void check_policy(const std::string &p) {
    require(std::find(policies.begin(), policies.end(), p) != policies.end(),
            "Policy must be local, online or owner");
}
void validate(const Json &s) {
    keys(s,
         {"schema_version", "name", "devices", "tickets", "events", "faults", "deadline", "max_attempts"});
    require(integer(s.at("schema_version"), 1, 1), "Unsupported schema version");
    if (s.contains("name"))
        require(s["name"].is_string() && s["name"].get_ref<const std::string &>().size() <= 120,
                "Invalid name");
    std::set<std::string> devices, scans;
    require(s.at("devices").is_array() && !s["devices"].empty() && s["devices"].size() <= 64,
            "Expected 1 to 64 devices");
    for (const auto &d : s["devices"])
        require(identifier(d) && devices.insert(d.get<std::string>()).second,
                "Invalid or duplicate device");
    require(s.at("tickets").is_object() && s["tickets"].size() <= 4096, "Invalid ticket owners");
    for (const auto &[ticket, owner] : s["tickets"].items())
        require(identifier(ticket) && identifier(owner) && devices.contains(owner.get<std::string>()),
                "Invalid ticket or owner");
    require(s.at("events").is_array() && s["events"].size() <= 4096, "Expected up to 4096 events");
    for (const auto &e : s["events"]) {
        const std::string type = e.at("type");
        if (type == "scan") {
            keys(e, {"tick", "type", "device", "ticket", "scan_id"});
            require(identifier(e.at("ticket")) && identifier(e.at("scan_id")) &&
                        scans.insert(e["scan_id"].get<std::string>()).second,
                    "Invalid ticket or duplicate scan ID");
        } else {
            keys(e, {"tick", "type", "device"});
            require(type == "connect" || type == "disconnect" || type == "crash" || type == "restart",
                    "Unknown event type");
        }
        require(identifier(e.at("device")) && devices.contains(e["device"].get<std::string>()),
                "Unknown device");
        require(integer(e.at("tick"), 0, 100000000), "Invalid tick");
    }
    if (s.contains("deadline"))
        require(integer(s["deadline"], 0, 100000000), "Invalid service deadline");
    if (s.contains("max_attempts"))
        require(integer(s["max_attempts"], 1, 16), "Invalid retry budget");
    if (!s.contains("faults"))
        return;
    require(s["faults"].is_array() && s["faults"].size() <= 4096, "Invalid fault plan");
    std::set<std::tuple<std::string, int, std::string>> messages;
    for (const auto &f : s["faults"]) {
        keys(f, {"scan_id", "attempt", "direction", "action", "ticks"});
        require(identifier(f.at("scan_id")) && scans.contains(f["scan_id"].get<std::string>()),
                "Fault refers to unknown scan");
        require(integer(f.at("attempt"), 1, 16), "Invalid attempt");
        require(f.at("direction") == "request" || f["direction"] == "reply", "Invalid direction");
        require(f.at("action") == "delay" || f["action"] == "drop" || f["action"] == "copy",
                "Invalid fault action");
        if (f["action"] == "delay")
            require(f.contains("ticks"), "Delay requires ticks");
        if (f.contains("ticks"))
            require(integer(f["ticks"], 0, 1000000), "Invalid delay");
        require(messages
                    .emplace(f["scan_id"].get<std::string>(), f["attempt"].get<int>(),
                             f["direction"].get<std::string>())
                    .second,
                "Duplicate message fault");
    }
}
Json scenario(const std::string &name) {
    if (name != "online" && name != "double_entry" && name != "reversed" && name != "lost_reply" &&
        name != "availability")
        throw std::invalid_argument("Unknown sample");
    Json s = {{"schema_version", 1},     {"name", name},
              {"devices", {"A", "B"}},   {"tickets", {{"T-42", "A"}}},
              {"events", Json::array()}, {"faults", Json::array()},
              {"deadline", 25}};
    auto event = [&](int t, std::string type, std::string device) {
        s["events"].push_back({{"tick", t}, {"type", type}, {"device", device}});
    };
    auto scan = [&](int t, std::string d, std::string id, std::string ticket) {
        event(t, "scan", d);
        s["events"].back().update(Json{{"scan_id", id}, {"ticket", ticket}});
    };
    if (name == "lost_reply") {
        scan(1, "A", "a1", "T-42");
        event(2, "crash", "A");
        event(3, "restart", "A");
        s["faults"].push_back(
            {{"scan_id", "a1"}, {"attempt", 1}, {"direction", "reply"}, {"action", "drop"}});
    } else {
        if (name != "online") {
            event(0, "disconnect", "A");
            event(0, "disconnect", "B");
        }
        scan(10, "A", "a1", "T-42");
        if (name == "availability")
            s["tickets"]["T-43"] = "A";
        scan(20, "B", "b1", name == "availability" ? "T-43" : "T-42");
        if (name != "online") {
            event(30, "connect", name == "reversed" ? "A" : "B");
            event(40, "connect", name == "reversed" ? "B" : "A");
        }
    }
    return s;
}
Json fault_plan(const Json &s, unsigned seed) {
    std::mt19937 rng(seed);
    Json plan = Json::array();
    for (const auto &e : s.at("events")) {
        if (e["type"] != "scan")
            continue;
        for (auto direction : {"request", "reply"}) {
            auto v = rng() % 8;
            if (v > 2)
                continue;
            Json f = {{"scan_id", e["scan_id"]},
                      {"attempt", 1},
                      {"direction", direction},
                      {"action", v == 0   ? "drop"
                                 : v == 1 ? "delay"
                                          : "copy"}};
            if (v == 1)
                f["ticks"] = rng() % 5;
            plan.push_back(f);
        }
    }
    return plan;
}
} // namespace lab
