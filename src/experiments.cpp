#include "lab/lab.hpp"
#include <algorithm>
#include <fstream>
#include <random>
#include <set>

namespace lab {
namespace {
Json signature(const Json &report) {
    if (!report.at("complete").get<bool>() || report["first_violation"].is_null())
        return nullptr;
    auto &v = report.at("first_violation");
    return {{"rule", v["rule"]}, {"ticket", v["ticket"]}, {"policy", report.at("policy")}};
}
Json without_chunk(Json s, std::size_t start, std::size_t size) {
    auto &events = s["events"];
    events.erase(events.begin() + start, events.begin() + std::min(start + size, events.size()));
    std::set<std::string> ids;
    for (const auto &e : events)
        if (e.contains("scan_id"))
            ids.insert(e.at("scan_id"));
    auto &faults = s["faults"];
    if (!faults.is_array())
        faults = Json::array();
    for (auto it = faults.begin(); it != faults.end();) {
        if (!ids.contains(it->at("scan_id").get<std::string>()))
            it = faults.erase(it);
        else
            ++it;
    }
    return s;
}
Json workload(int devices, int duration, unsigned seed, bool duplicate) {
    std::mt19937 rng(seed);
    Json s = {{"schema_version", 1},      {"name", duplicate ? "duplicate-attempt" : "valid-only"},
              {"devices", Json::array()}, {"tickets", Json::object()},
              {"events", Json::array()},  {"deadline", 7}};
    for (int i = 0; i < devices; ++i) {
        auto d = "G" + std::to_string(i);
        s["devices"].push_back(d);
        s["events"].push_back({{"tick", 0}, {"type", "disconnect"}, {"device", d}});
    }
    for (int i = 0; i < 8; ++i) {
        auto ticket = "T-" + std::to_string(duplicate ? i / 2 : i);
        auto d = "G" + std::to_string((i + seed) % devices);
        if (!s["tickets"].contains(ticket))
            s["tickets"][ticket] = "G" + std::to_string(rng() % devices);
        s["events"].push_back({{"tick", 1 + i},
                               {"type", "scan"},
                               {"device", d},
                               {"ticket", ticket},
                               {"scan_id", "s" + std::to_string(i)}});
    }
    for (const auto &d : s["devices"])
        s["events"].push_back({{"tick", duration}, {"type", "connect"}, {"device", d}});
    s["faults"] = fault_plan(s, seed);
    return s;
}
} // namespace
Json generate(unsigned seed, int count) {
    if (count < 1 || count > 2048)
        throw std::invalid_argument("Event count must be 1 to 2048");
    std::mt19937 rng(seed);
    Json s = scenario("double_entry");
    s["name"] = "generated-" + std::to_string(seed);
    s["events"] = Json::array();
    for (int i = 0; i < count; ++i) {
        std::string device = rng() % 2 ? "A" : "B";
        std::string type =
            std::vector<std::string>{"scan", "scan", "scan", "disconnect", "connect", "restart"}[rng() % 6];
        Json e = {{"tick", i}, {"type", type}, {"device", device}};
        if (type == "scan") {
            e["scan_id"] = "s" + std::to_string(i);
            e["ticket"] = "T-42";
        }
        s["events"].push_back(e);
    }
    for (const auto &d : s["devices"])
        s["events"].push_back({{"tick", count}, {"type", "connect"}, {"device", d}});
    s["faults"] = fault_plan(s, seed);
    return s;
}
Json reduce(const Json &fixture, const std::string &policy) {
    auto target = signature(simulate(fixture, policy));
    if (target.is_null())
        throw std::invalid_argument("Reduction needs a completed run with a safety violation");
    Json current = fixture;
    auto original = fixture["events"].size();
    for (std::size_t chunk = std::max<std::size_t>(1, original / 2);;
         chunk = std::max<std::size_t>(1, chunk / 2)) {
        bool changed;
        do {
            changed = false;
            for (std::size_t start = 0; start < current["events"].size(); start += chunk) {
                auto proposed = without_chunk(current, start, chunk);
                if (signature(simulate(proposed, policy)) == target) {
                    current = std::move(proposed);
                    changed = true;
                    break;
                }
            }
        } while (changed);
        if (chunk == 1)
            break;
    }
    auto remaining = current["events"].size();
    return {{"original", fixture},
            {"fixture", current},
            {"signature", target},
            {"original_events", original},
            {"reduced_events", remaining},
            {"reduction_fraction", double(original - remaining) / original},
            {"minimality", "single-event deletion"}};
}
void export_regression(const Json &fixture, const std::string &policy, const fs::path &dir) {
    if (fs::exists(dir) && !fs::is_empty(dir))
        throw std::invalid_argument("Export directory must be new or empty");
    auto result = reduce(fixture, policy);
    write_json(dir / "original.json", fixture);
    write_json(dir / "fixture.json", result["fixture"]);
    write_json(dir / "reduction.json", result);
    std::ofstream test(dir / "regression.cmake");
    test.exceptions(std::ios::badbit | std::ios::failbit);
    test << "execute_process(COMMAND \"${LAB}\" check \"${CMAKE_CURRENT_LIST_DIR}/fixture.json\" --policy "
         << policy
         << " RESULT_VARIABLE result)\nif(NOT result STREQUAL \"0\")\n  message(FATAL_ERROR "
            "\"Single-admission regression\")\nendif()\n";
}
Json benchmark(const fs::path &dir) {
    fs::create_directories(dir);
    Json rows = Json::array(), totals = Json::object();
    for (bool duplicate : {false, true})
        for (int devices : {2, 8})
            for (int duration : {9, 15, 30})
                for (unsigned seed = 0; seed < 10; ++seed) {
                    auto fixture = workload(devices, duration, seed, duplicate);
                    auto name = fixture["name"].get<std::string>();
                    auto id = name + "-" + std::to_string(devices) + "-" + std::to_string(duration) + "-" +
                              std::to_string(seed);
                    write_json(dir / "fixtures" / (id + ".json"), fixture);
                    for (const auto &policy : policies) {
                        auto r = simulate(fixture, policy);
                        Tick last = duration;
                        for (const auto &e : r["trace"])
                            if (e.value("settled", false))
                                last = std::max(last, e["tick"].get<Tick>());
                        auto row = r["summary"];
                        row.update(Json{{"fixture", id},
                                        {"workload", name},
                                        {"policy", policy},
                                        {"devices", devices},
                                        {"outage_ticks", duration},
                                        {"seed", seed},
                                        {"status", r["status"]},
                                        {"recovery_ticks",
                                         r["complete"] == true ? Json(last - duration) : Json(nullptr)}});
                        rows.push_back(row);
                        auto &total = totals[name][policy];
                        if (total.is_null())
                            total = Json::object();
                        total["runs"] = total.value("runs", 0) + 1;
                        total["incomplete"] = total.value("incomplete", 0) + int(r["complete"] == false);
                        for (auto key : {"extra_admissions", "served_by_deadline", "valid_issued",
                                         "redirects", "deferrals", "pending"})
                            total[key] = total.value(key, 0) + row[key].get<int>();
                    }
                }
    Json manifest = {
        {"schema_version", 1},     {"version", "1.0.0"},          {"time_unit", "simulation ticks"},
        {"device_counts", {2, 8}}, {"outage_ticks", {9, 15, 30}}, {"seed_range", {0, 9}},
        {"deadline", 7},           {"policies", policies},        {"runs", rows.size()},
        {"totals", totals}};
    write_json(dir / "results.json", rows);
#ifdef LAB_REVISION
#define LAB_STRINGIZE_INNER(value) #value
#define LAB_STRINGIZE(value) LAB_STRINGIZE_INNER(value)
    manifest["source_revision"] = LAB_STRINGIZE(LAB_REVISION);
#endif
    write_json(dir / "manifest.json", manifest);
    return manifest;
}
} // namespace lab
