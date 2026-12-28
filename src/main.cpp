#include "lab/lab.hpp"
#include <algorithm>
#include <charconv>
#include <iostream>

using namespace lab;
namespace {
int number(const std::string &s) {
    int n = 0;
    auto [end, err] = std::from_chars(s.data(), s.data() + s.size(), n);
    if (err != std::errc{} || end != s.data() + s.size() || n < 0)
        throw std::invalid_argument("Expected a nonnegative integer");
    return n;
}
void help() {
    std::cout << "offline-sync [run|check|compare] [fixture.json] [--policy local|online|owner] [--json]\n"
              << "offline-sync replay <report-or-fixture.json> [--json]\n"
              << "offline-sync sample <online|double_entry|reversed|lost_reply|availability> [--out file]\n"
              << "offline-sync generate [--seed N] [--count N] [--out file]\n"
              << "offline-sync find [--seed N] [--count N] [--out directory]\n"
              << "offline-sync reduce <file> [--policy NAME] --out <new-directory>\n"
              << "offline-sync benchmark [--out directory]\n"
              << "offline-sync serve [--port 8080] [--assets web/dist] [--runs runs]\n"
              << "Run options: --steps N, --seed N (resolve a new fault plan), --out file\n";
}
} // namespace
int main(int argc, char **argv) {
    try {
        std::vector<std::string> words;
        std::map<std::string, std::string> options;
        bool json = false;
        for (int i = 1; i < argc; ++i) {
            std::string arg = argv[i];
            if (arg == "--help" || arg == "-h") {
                help();
                return 0;
            }
            if (arg == "--json") {
                json = true;
                continue;
            }
            if (arg.starts_with("--")) {
                static const std::vector<std::string> keys = {"--policy", "--seed", "--count",  "--out",
                                                              "--steps",  "--port", "--assets", "--runs"};
                if (std::find(keys.begin(), keys.end(), arg) == keys.end() || ++i >= argc)
                    throw std::invalid_argument("Invalid option " + arg);
                options[arg] = argv[i];
                continue;
            }
            words.push_back(arg);
        }
        auto opt = [&](std::string key, std::string def) {
            return options.contains(key) ? options.at(key) : def;
        };
        std::string cmd = words.empty() ? "run" : words[0];
        if (cmd.ends_with(".json")) {
            words.insert(words.begin(), "run");
            cmd = "run";
        }
        std::string file = words.size() > 1 ? words[1] : "", policy = opt("--policy", "local");
        int limit = number(opt("--steps", "10000"));
        auto emit = [&](const Json &j) {
            if (options.contains("--out"))
                write_json(options["--out"], j);
            else
                std::cout << j.dump(2) << '\n';
        };
        if (cmd == "serve") {
#ifdef LAB_WASI
            throw std::invalid_argument(
                "Use node tools/serve-wasi.mjs for the local WebAssembly dashboard");
#else
            serve(number(opt("--port", "8080")), opt("--assets", "web/dist"), opt("--runs", "runs"));
            return 0;
#endif
        }
        if (cmd == "sample") {
            emit(scenario(file));
            return 0;
        }
        if (cmd == "generate") {
            emit(generate(number(opt("--seed", "1")), number(opt("--count", "24"))));
            return 0;
        }
        if (cmd == "benchmark") {
            std::cout << benchmark(opt("--out", "experiments/generated")).dump(2) << '\n';
            return 0;
        }
        if (cmd == "find") {
            unsigned seed = number(opt("--seed", "1"));
            int count = number(opt("--count", "24"));
            for (unsigned i = 0; i < 256; ++i) {
                auto s = generate(seed + i, count), r = simulate(s, policy);
                if (r["status"] == "FAIL") {
                    export_regression(s, policy, opt("--out", "regression-export"));
                    std::cout << "Saved failing seed " << seed + i << '\n';
                    return 0;
                }
            }
            throw std::runtime_error("No complete safety failure found in 256 seeds");
        }
        if (cmd != "run" && cmd != "replay" && cmd != "check" && cmd != "compare" && cmd != "reduce")
            throw std::invalid_argument("Unknown command: " + cmd);
        if ((cmd == "replay" || cmd == "reduce") && file.empty())
            throw std::invalid_argument("Expected a fixture or report path");
        auto input = file.empty() ? scenario("double_entry") : read_json(file);
        auto s = input.contains("fixture") ? input.at("fixture") : input;
        if (input.contains("policy") && !options.contains("--policy"))
            policy = input.at("policy");
        if (input.contains("step_limit") && !options.contains("--steps"))
            limit = input.at("step_limit");
        if (options.contains("--seed")) {
            if (cmd == "replay")
                throw std::invalid_argument("Replay uses the saved fault plan");
            validate(s);
            s["faults"] = fault_plan(s, number(options["--seed"]));
        }
        if (cmd == "reduce") {
            export_regression(s, policy, opt("--out", "regression-export"));
            return 0;
        }
        if (cmd == "compare") {
            emit(compare(s, limit));
            return 0;
        }
        auto r = simulate(s, policy, limit);
        if (json || options.contains("--out"))
            emit(r);
        else {
            for (const auto &e : r["trace"])
                std::cout << e["tick"] << "  " << e["actor"].get<std::string>() << "  "
                          << e["type"].get<std::string>() << "  " << e.value("scan_id", "-") << "  "
                          << e["decision"].get<std::string>() << '\n';
            std::cout << r["status"].get<std::string>() << "  " << r["summary"].dump()
                      << "\nFirst violation: " << r["first_violation"].dump()
                      << "\nClaims: " << r["claims"].dump() << '\n';
        }
        return cmd == "check" && r["status"] != "PASS" ? 1 : 0;
    } catch (const std::exception &e) {
        std::cerr << "offline-sync: " << e.what() << '\n';
        return 2;
    }
}
