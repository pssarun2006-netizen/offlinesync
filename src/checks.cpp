#include "lab/lab.hpp"
#include <set>
namespace lab {
Json check_trace(const Json &trace, const Json &fixture) {
    Json first = nullptr, admissions = Json::array();
    std::map<std::string, int> counts;
    int extras = 0, served = 0, redirects = 0, deferrals = 0, issued = 0;
    Tick deadline = fixture.value("deadline", Tick{100000000});
    for (std::size_t i = 0; i < trace.size(); ++i) {
        const auto &row = trace[i];
        if (row["type"] == "scan" && fixture["tickets"].contains(row.at("ticket").get<std::string>()))
            ++issued;
        if (row["decision"] == "redirected")
            ++redirects;
        if (row["decision"] == "deferred")
            ++deferrals;
        if (!row.value("admitted", false))
            continue;
        admissions.push_back({{"tick", row["tick"]},
                              {"device", row["device"]},
                              {"ticket", row["ticket"]},
                              {"scan_id", row["scan_id"]}});
        if (row["tick"] <= deadline)
            ++served;
        if (++counts[row.at("ticket").get<std::string>()] > 1) {
            ++extras;
            if (first.is_null())
                first = {{"rule", "single_admission"},
                         {"ticket", row["ticket"]},
                         {"scan_id", row["scan_id"]},
                         {"tick", row["tick"]},
                         {"index", i}};
        }
    }
    return {{"first_violation", first},
            {"admissions", admissions},
            {"summary",
             {{"admissions", admissions.size()},
              {"extra_admissions", extras},
              {"redirects", redirects},
              {"deferrals", deferrals},
              {"valid_issued", issued},
              {"served_by_deadline", served},
              {"deadline", deadline}}}};
}
} // namespace lab
