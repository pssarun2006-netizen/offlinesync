#include "lab/lab.hpp"
#include <httplib.h>
#include <atomic>
#include <iostream>
#include <random>
#include <mutex>

namespace lab {
void serve(int port, const fs::path &assets, const fs::path &runs) {
    if (port < 1 || port > 65535)
        throw std::invalid_argument("Invalid port");
    fs::create_directories(runs);
    httplib::Server api;
    if (fs::exists(assets / "index.html"))
        api.set_mount_point("/", assets.string());
    api.set_payload_max_length(1024 * 1024);
    auto json = [](auto &res, const Json &body) { res.set_content(body.dump(), "application/json"); };
    auto fixture = [](const Json &body) -> const Json & { return body.at("fixture"); };
    api.Get("/samples/([a-z_]+)", [&](const auto &req, auto &res) {
        try {
            json(res, scenario(req.matches[1].str()));
        } catch (const std::invalid_argument &) {
            res.status = 404;
            json(res, {{"error", "Unknown sample"}});
        }
    });
    std::mutex files;
    api.Post("/runs", [&](const auto &req, auto &res) {
        try {
            auto body = Json::parse(req.body);
            if (!body.is_object())
                throw std::invalid_argument("Expected a run request");
            const Json steps = body.value("step_limit", Json(default_limit));
            if (!steps.is_number_integer() || steps < 1 || steps > default_limit)
                throw std::invalid_argument("API step limit must be an integer from 1 to 10000");
            auto limit = steps.get<int>();
            auto report = simulate(fixture(body), body.value("policy", "local"), limit);
            std::string id;
            {
                std::lock_guard lock(files);
                do {
                    id = std::to_string(std::random_device{}()) + "-" +
                         std::to_string(std::random_device{}());
                } while (fs::exists(runs / (id + ".json")));
                auto staging = runs / (id + ".tmp");
                write_json(staging, report);
                fs::rename(staging, runs / (id + ".json"));
            }
            res.status = 201;
            json(res, {{"id", id},
                       {"status", report["status"]},
                       {"summary", report["summary"]},
                       {"first_violation", report["first_violation"]}});
        } catch (const Json::exception &e) {
            res.status = 422;
            json(res, {{"error", e.what()}});
        } catch (const std::invalid_argument &e) {
            res.status = 422;
            json(res, {{"error", e.what()}});
        }
    });
    api.Get(R"(/runs/([0-9]+-[0-9]+)(/fixture)?)", [&](const auto &req, auto &res) {
        auto path = runs / (req.matches[1].str() + ".json");
        if (!fs::exists(path)) {
            res.status = 404;
            json(res, {{"error", "Unknown run"}});
            return;
        }
        auto r = read_json(path);
        if (!req.matches[2].matched) {
            json(res, r);
            return;
        }
        json(res, {{"schema_version", 1},
                   {"fixture", r["fixture"]},
                   {"policy", r["policy"]},
                   {"step_limit", r["step_limit"]}});
    });
    api.set_exception_handler([&](const auto &, auto &res, std::exception_ptr) {
        res.status = 500;
        json(res, {{"error", "Run could not be stored or loaded"}});
    });
    std::cout << "OfflineSync Lab at http://127.0.0.1:" << port << "\n" << std::flush;
    if (!api.listen("127.0.0.1", port))
        throw std::runtime_error("Could not listen on loopback");
}
} // namespace lab
