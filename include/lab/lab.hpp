#pragma once
#include "engine.hpp"
#include <filesystem>
#include <map>
#include <memory>
#include <optional>

namespace lab {
namespace fs = std::filesystem;
inline constexpr int default_limit = 10000;
inline const std::vector<std::string> policies{"local", "online", "owner"};
Json read_json(const fs::path &path);
void write_json(const fs::path &path, const Json &data);
void validate(const Json &fixture);
void check_policy(const std::string &policy);
Json scenario(const std::string &name);
Json fault_plan(const Json &scenario, unsigned seed);
Json simulate(const Json &fixture, const std::string &policy = "local", int limit = default_limit);
Json compare(const Json &fixture, int limit = default_limit);
Json check_trace(const Json &trace, const Json &fixture);
Json generate(unsigned seed, int count);
Json reduce(const Json &fixture, const std::string &policy);
void export_regression(const Json &fixture, const std::string &policy, const fs::path &dir);
Json benchmark(const fs::path &dir);
void serve(int port, const fs::path &assets, const fs::path &runs);

struct Operation {
    std::string id, ticket, device;
    bool operator==(const Operation &) const = default;
};
struct ClaimResult {
    std::string outcome;
    bool replayed;
};
class Store {
  public:
    virtual ~Store() = default;
    virtual ClaimResult claim(const Operation &) = 0;
    virtual Json read_state() = 0;
    virtual Json winning_scan(const std::string &ticket);
};
Json simulate_with_store(const Json &fixture, const std::string &policy, int limit, Store &server);
class MemoryStore final : public Store {
    std::map<std::string, std::pair<Operation, std::string>> operations_;
    std::map<std::string, std::string> claims_;

  public:
    ClaimResult claim(const Operation &) override;
    Json read_state() override;
    Json winning_scan(const std::string &ticket) override;
};
#ifdef LAB_POSTGRES
std::unique_ptr<Store> postgres_store(const std::string &dsn, const std::string &run_id);
#endif

class TempDir {
  public:
    fs::path path;
    TempDir();
    ~TempDir();
    TempDir(const TempDir &) = delete;
};
class DeviceDisk {
    struct Impl;
    std::unique_ptr<Impl> impl_;

  public:
    explicit DeviceDisk(const fs::path &);
    ~DeviceDisk();
    bool used_or_pending(const std::string &ticket);
    void record(const Operation &, bool admit, Tick now);
    void settle(const Operation &, const std::string &outcome, bool admit, Tick now);
    int attempt(const std::string &id);
    bool admitted(const std::string &id);
    void sent(const std::string &id);
    std::vector<Operation> pending(const std::string &device);
    Json snapshot();
};
} // namespace lab
