#include "lab/lab.hpp"
#include <sqlite3.h>
#include <array>
#include <random>
#include <stdexcept>

namespace lab {
Json Store::winning_scan(const std::string &ticket) {
    return read_state().at("claims").value(ticket, Json(nullptr));
}
Json MemoryStore::winning_scan(const std::string &ticket) {
    auto winner = claims_.find(ticket);
    return winner == claims_.end() ? Json(nullptr) : Json(winner->second);
}
ClaimResult MemoryStore::claim(const Operation &op) {
    auto prior = operations_.find(op.id);
    if (prior != operations_.end()) {
        if (prior->second.first != op)
            throw std::invalid_argument("Operation ID payload mismatch");
        return {prior->second.second, true};
    }
    bool won = claims_.emplace(op.ticket, op.id).second;
    std::string outcome = won ? "won" : "conflict";
    operations_.emplace(op.id, std::make_pair(op, outcome));
    return {outcome, false};
}
Json MemoryStore::read_state() {
    Json operations = Json::object();
    for (const auto &[id, entry] : operations_)
        operations[id] = {
            {"ticket", entry.first.ticket}, {"device", entry.first.device}, {"outcome", entry.second}};
    return {{"operations", operations}, {"claims", claims_}};
}
TempDir::TempDir() {
    for (int i = 0; i < 32; ++i) {
        path = fs::temp_directory_path() /
               ("offline-sync-" + std::to_string(std::random_device{}()) + "-" + std::to_string(i));
        if (fs::create_directory(path))
            return;
    }
    throw std::runtime_error("Could not allocate a simulation directory");
}
TempDir::~TempDir() {
    std::error_code ec;
    fs::remove_all(path, ec);
}

struct DeviceDisk::Impl {
    sqlite3 *db = nullptr;
    explicit Impl(const fs::path &path) {
        auto utf8 = path.u8string();
        if (sqlite3_open(reinterpret_cast<const char *>(utf8.c_str()), &db) != SQLITE_OK) {
            std::string error = sqlite3_errmsg(db);
            sqlite3_close(db);
            throw std::runtime_error(error);
        }
    }
    ~Impl() { sqlite3_close(db); }
    using Rows = std::vector<std::vector<std::string>>;
    Rows query(const char *sql, const std::vector<std::string> &args = {}) {
        sqlite3_stmt *raw = nullptr;
        int rc = sqlite3_prepare_v2(db, sql, -1, &raw, nullptr);
        std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> stmt(raw, sqlite3_finalize);
        if (rc != SQLITE_OK)
            throw std::runtime_error(sqlite3_errmsg(db));
        for (std::size_t i = 0; i < args.size(); ++i)
            if (sqlite3_bind_text(raw, static_cast<int>(i + 1), args[i].c_str(), -1, SQLITE_TRANSIENT) !=
                SQLITE_OK)
                throw std::runtime_error(sqlite3_errmsg(db));
        Rows rows;
        while ((rc = sqlite3_step(raw)) == SQLITE_ROW) {
            auto &row = rows.emplace_back();
            for (int i = 0; i < sqlite3_column_count(raw); ++i)
                row.emplace_back(reinterpret_cast<const char *>(sqlite3_column_text(raw, i)));
        }
        if (rc != SQLITE_DONE)
            throw std::runtime_error(sqlite3_errmsg(db));
        return rows;
    }
    void transaction(const std::function<void()> &action) {
        query("BEGIN IMMEDIATE");
        try {
            action();
            query("COMMIT");
        } catch (...) {
            query("ROLLBACK");
            throw;
        }
    }
    void admit(const Operation &op, Tick tick) {
        query("INSERT INTO admissions(id,ticket,tick) VALUES(?,?,?)",
              {op.id, op.ticket, std::to_string(tick)});
    }
};
DeviceDisk::DeviceDisk(const fs::path &path) : impl_(std::make_unique<Impl>(path)) {
    impl_->query("PRAGMA journal_mode=WAL");
    impl_->query("CREATE TABLE IF NOT EXISTS admissions(id TEXT PRIMARY KEY,ticket TEXT UNIQUE NOT "
                 "NULL,tick INTEGER NOT NULL)");
    impl_->query("CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY,ticket TEXT NOT NULL,attempt "
                 "INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'pending')");
}
DeviceDisk::~DeviceDisk() = default;
bool DeviceDisk::used_or_pending(const std::string &ticket) {
    return !impl_
                ->query("SELECT 1 FROM admissions WHERE ticket=? UNION ALL SELECT 1 FROM outbox WHERE "
                        "ticket=? AND status='pending' LIMIT 1",
                        {ticket, ticket})
                .empty();
}
void DeviceDisk::record(const Operation &op, bool admit, Tick tick) {
    impl_->transaction([&] {
        impl_->query("INSERT INTO outbox(id,ticket) VALUES(?,?)", {op.id, op.ticket});
        if (admit)
            impl_->admit(op, tick);
    });
}
void DeviceDisk::settle(const Operation &op, const std::string &outcome, bool admit, Tick now) {
    impl_->transaction([&] {
        impl_->query("UPDATE outbox SET status=? WHERE id=? AND status='pending'", {outcome, op.id});
        if (sqlite3_changes(impl_->db) != 1)
            throw std::logic_error("Operation already settled");
        if (admit)
            impl_->admit(op, now);
    });
}
int DeviceDisk::attempt(const std::string &id) {
    auto rows = impl_->query("SELECT attempt FROM outbox WHERE id=? AND status='pending'", {id});
    return rows.empty() ? -1 : std::stoi(rows.front().front());
}
bool DeviceDisk::admitted(const std::string &id) {
    return !impl_->query("SELECT 1 FROM admissions WHERE id=?", {id}).empty();
}
void DeviceDisk::sent(const std::string &id) {
    impl_->query("UPDATE outbox SET attempt=attempt+1 WHERE id=? AND status='pending'", {id});
}
std::vector<Operation> DeviceDisk::pending(const std::string &device) {
    std::vector<Operation> ops;
    for (const auto &r : impl_->query("SELECT id,ticket FROM outbox WHERE status='pending' ORDER BY rowid"))
        ops.push_back({r[0], r[1], device});
    return ops;
}
Json DeviceDisk::snapshot() {
    auto r = impl_->query(
        "SELECT (SELECT count(*) FROM admissions), (SELECT count(*) FROM outbox WHERE status='pending')");
    return {{"admissions", std::stoi(r[0][0])}, {"outbox", std::stoi(r[0][1])}};
}
} // namespace lab
