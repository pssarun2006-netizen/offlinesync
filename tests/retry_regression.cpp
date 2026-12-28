#include "lab/lab.hpp"
#include <iostream>
#include <set>

namespace {
class RetryTransport final : public lab::Store {
    lab::MemoryStore server_;
    std::set<std::string> delivered_;
    bool mutate_;

  public:
    explicit RetryTransport(bool mutate) : mutate_(mutate) {}
    lab::ClaimResult claim(const lab::Operation &request) override {
        auto transmitted = request;
        if (!delivered_.insert(request.id).second && mutate_) {
            transmitted.id += "-retry";
        }
        return server_.claim(transmitted);
    }
    lab::Json read_state() override { return server_.read_state(); }
};
} // namespace

int main(int argc, char **argv) {
    try {
        RetryTransport transport(argc == 2 && std::string(argv[1]) == "--mutate-retry-id");
        auto report =
            lab::simulate_with_store(lab::scenario("lost_reply"), "online", lab::default_limit, transport);
        bool passed = report["claims"].size() == 1 && report["operations"].size() == 1 &&
                      report["admissions"].size() == 1 && report["pending"].empty();
        std::cout << (passed ? "PASS" : "FAIL") << " retry identity: " << report["operations"].size()
                  << " operations, " << report["claims"].size() << " claims, "
                  << report["admissions"].size() << " admissions, " << report["pending"].size()
                  << " pending\n";
        return passed ? 0 : 1;
    } catch (const std::exception &error) {
        std::cerr << error.what() << '\n';
        return 2;
    }
}
