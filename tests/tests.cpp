#include "lab/lab.hpp"
#include <functional>
#include <iostream>
#include <set>
using namespace lab;
namespace {
void expect(bool ok, const std::string &msg) {
    if (!ok)
        throw std::runtime_error(msg);
}
void rejects(const std::function<void()> &f) {
    try {
        f();
    } catch (const std::exception &) {
        return;
    }
    throw std::runtime_error("Expected rejection");
}
Json fault(std::string action, std::string direction, int delay = 0) {
    return {
        {"attempt", 1}, {"scan_id", "a1"}, {"direction", direction}, {"action", action}, {"ticks", delay}};
}
} // namespace
int main() {
    std::vector<std::pair<std::string, std::function<void()>>> tests;
    auto add = [&](std::string name, std::function<void()> fn) { tests.emplace_back(name, fn); };
    add("two online gates", [&] {
        auto r = simulate(scenario("online"));
        expect(r["status"] == "PASS" && r["summary"]["admissions"] == 1 && r["claims"]["T-42"] == "a1",
               "online");
    });
    add("offline incident and reversal", [&] {
        for (auto name : {"double_entry", "reversed"}) {
            auto r = simulate(scenario(name));
            expect(r["status"] == "FAIL" && r["summary"]["extra_admissions"] == 1 &&
                       r["first_violation"]["tick"] == 20,
                   "detector");
            expect(r["claims"]["T-42"] == (std::string(name) == "reversed" ? "a1" : "b1"), "winner");
        }
    });
    add("before reconnect and step limit", [&] {
        auto s = scenario("double_entry");
        s["events"].erase(s["events"].begin() + 4, s["events"].end());
        auto r = simulate(s);
        expect(r["claims"].empty() && r["summary"]["pending"] == 2 &&
                   r["summary"]["extra_admissions"] == 1 && r["status"] == "INCOMPLETE",
               "pending");
        expect(simulate(s, "local", 1)["step_limit_reached"] == true, "bounded");
    });
    add("repeated scan, unknown ticket, two valid tickets", [&] {
        auto s = scenario("online");
        s["events"][1]["device"] = "A";
        expect(simulate(s)["trace"].back()["decision"] == "already_used_or_pending", "repeat");
        s["events"][1]["ticket"] = "X";
        expect(simulate(s)["trace"].back()["decision"] == "unknown_ticket", "unknown");
        s["tickets"]["X"] = "B";
        expect(simulate(s)["summary"]["admissions"] == 2, "two valid");
    });
    add("scenario validation", [&] {
        auto s = scenario("online");
        auto bad = s;
        bad["devices"].push_back("A");
        rejects([&] { validate(bad); });
        for (auto key : {"device", "tick", "scan_id", "ticket", "type"}) {
            bad = s;
            bad["events"][0].erase(key);
            rejects([&] { validate(bad); });
        }
        for (auto kv : std::vector<std::pair<std::string, Json>>{{"device", "absent"},
                                                                 {"tick", 1.5},
                                                                 {"tick", -1},
                                                                 {"tick", true},
                                                                 {"type", "unexpected"},
                                                                 {"scan_id", "b1"}}) {
            bad = s;
            bad["events"][0][kv.first] = kv.second;
            rejects([&] { validate(bad); });
        }
    });
    add("equal ticks, seeded plan and past scheduling", [&] {
        auto s = scenario("online");
        s["events"][1]["tick"] = 10;
        s["faults"] = fault_plan(s, 22);
        auto baseline = simulate(s).dump();
        for (int i = 0; i < 20; i++)
            expect(simulate(s).dump() == baseline, "determinism");
        std::swap(s["events"][0], s["events"][1]);
        expect(simulate(s).dump() != baseline, "tie order");
        Engine e;
        e.schedule({4, Json::object()});
        e.run([](const Event &) { return Transition{}; }, 1);
        rejects([&] { e.schedule({3, Json::object()}); });
    });
    add("policy availability and duplicate safety", [&] {
        auto r = compare(scenario("double_entry"));
        expect(r[0]["summary"]["admissions"] == 2 && r[1]["summary"]["deferrals"] == 2 &&
                   r[2]["summary"]["redirects"] == 1 && r[2]["summary"]["extra_admissions"] == 0,
               "policies");
        auto a = compare(scenario("availability"));
        expect(a[0]["summary"]["served_by_deadline"] == 2 && a[1]["summary"]["served_by_deadline"] == 0 &&
                   a[2]["summary"]["served_by_deadline"] == 1 && a[2]["summary"]["valid_issued"] == 2,
               "availability");
    });
    add("request and reply faults, retries and copies", [&] {
        for (auto direction : {"request", "reply"})
            for (auto action : {"copy", "drop", "delay"}) {
                auto s = scenario("lost_reply");
                s["events"].erase(s["events"].begin() + 1, s["events"].end());
                s["faults"] = {fault(action, direction, 8)};
                auto r = simulate(s, "online");
                expect(r["status"] == "PASS" && r["summary"]["admissions"] == 1 &&
                           r["operations"].size() == 1 && r["pending"].empty(),
                       "idempotency");
            }
    });
    add("crash after commit and stable retry identity", [&] {
        auto r = simulate(scenario("lost_reply"), "online");
        expect(r["summary"]["admissions"] == 1 && r["claims"]["T-42"] == "a1" &&
                   r["operations"].size() == 1 && r["pending"].empty(),
               "lost acknowledgement");
        bool cached = false;
        for (auto &e : r["trace"])
            cached |= e["decision"] == "stored_outcome";
        expect(cached, "result cache");
    });
    add("payload mismatch and retry mutation control", [&] {
        MemoryStore s;
        Operation op{"a1", "T-42", "A"};
        auto original = s.claim(op);
        expect(s.claim(op).outcome == original.outcome, "retry");
        rejects([&] { s.claim({"a1", "different", "A"}); });
        op.id = "a1-attempt2";
        expect(s.claim(op).outcome == "conflict" && s.read_state()["operations"].size() == 2,
               "new retry ID mutation escaped detection");
    });
    add("restart before sync retains owner's used ticket", [&] {
        auto s = scenario("double_entry");
        s["events"].push_back({{"tick", 11}, {"type", "restart"}, {"device", "A"}});
        s["events"].push_back(
            {{"tick", 12}, {"type", "scan"}, {"device", "A"}, {"ticket", "T-42"}, {"scan_id", "a2"}});
        auto r = simulate(s, "owner");
        expect(r["summary"]["admissions"] == 1 && r["pending"].empty() && r["claims"]["T-42"] == "a1",
               "restart");
    });
    add("exhaustion is incomplete", [&] {
        auto s = scenario("lost_reply");
        s["max_attempts"] = 1;
        auto r = simulate(s);
        expect(r["status"] == "INCOMPLETE" && r["pending"].size() == 1 && r["claims"].size() == 1,
               "retry limit");
    });
    add("reducer preserves complete signature and local minimality", [&] {
        auto s = scenario("double_entry");
        auto reduced = reduce(s, "local");
        auto f = reduced["fixture"];
        auto r = simulate(f);
        expect(r["status"] == "FAIL" && r["first_violation"]["ticket"] == "T-42" &&
                   f["events"].size() < s["events"].size(),
               "reducer");
        for (std::size_t i = 0; i < f["events"].size(); ++i) {
            auto copy = f;
            copy["events"].erase(copy["events"].begin() + i);
            expect(simulate(copy)["status"] != "FAIL", "minimal");
        }
        rejects([&] { reduce(s, "owner"); });
    });
    int failed = 0;
    for (auto &[name, test] : tests) {
        try {
            test();
            std::cout << "PASS " << name << '\n';
        } catch (const std::exception &e) {
            ++failed;
            std::cerr << "FAIL " << name << ": " << e.what() << '\n';
        }
    }
    return failed ? 1 : 0;
}
