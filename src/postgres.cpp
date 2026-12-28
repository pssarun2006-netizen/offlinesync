#include "lab/lab.hpp"
#include "schema.hpp"
#include <libpq-fe.h>
#include <stdexcept>

namespace lab {
namespace {
using Result = std::unique_ptr<PGresult, decltype(&PQclear)>;
class Postgres final : public Store {
    std::unique_ptr<PGconn, decltype(&PQfinish)> db_;
    std::string run_;
    Result query(const char *sql, std::vector<std::string> values = {}) {
        std::vector<const char *> args;
        for (auto &v : values)
            args.push_back(v.c_str());
        Result r(values.empty() ? PQexec(db_.get(), sql)
                                : PQexecParams(db_.get(), sql, static_cast<int>(args.size()), nullptr,
                                               args.data(), nullptr, nullptr, 0),
                 PQclear);
        if (!r ||
            (PQresultStatus(r.get()) != PGRES_COMMAND_OK && PQresultStatus(r.get()) != PGRES_TUPLES_OK))
            throw std::runtime_error(PQerrorMessage(db_.get()));
        return r;
    }

  public:
    Postgres(const std::string &dsn, std::string run)
        : db_(PQconnectdb(dsn.c_str()), PQfinish), run_(std::move(run)) {
        if (PQstatus(db_.get()) != CONNECTION_OK)
            throw std::runtime_error("Could not connect to the lab PostgreSQL database");
        query("SET statement_timeout='8s'; SET lock_timeout='5s'");
        query(schema_sql);
    }
    ClaimResult claim(const Operation &op) override {
        query("BEGIN ISOLATION LEVEL READ COMMITTED");
        try {
            auto reserve = query("INSERT INTO lab_operations(run_id,scan_id,ticket,device) "
                                 "VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING scan_id",
                                 {run_, op.id, op.ticket, op.device});
            bool replay = PQntuples(reserve.get()) == 0;
            std::string outcome;
            if (replay) {
                auto prior =
                    query("SELECT ticket,device,outcome FROM lab_operations WHERE run_id=$1 AND scan_id=$2",
                          {run_, op.id});
                if (PQntuples(prior.get()) != 1 || PQgetvalue(prior.get(), 0, 0) != op.ticket ||
                    PQgetvalue(prior.get(), 0, 1) != op.device)
                    throw std::invalid_argument("Operation ID payload mismatch");
                outcome = PQgetvalue(prior.get(), 0, 2);
            } else {
                auto won = query("INSERT INTO lab_claims(run_id,ticket,scan_id) VALUES($1,$2,$3) ON "
                                 "CONFLICT DO NOTHING RETURNING scan_id",
                                 {run_, op.ticket, op.id});
                outcome = PQntuples(won.get()) ? "won" : "conflict";
                query("UPDATE lab_operations SET outcome=$3 WHERE run_id=$1 AND scan_id=$2",
                      {run_, op.id, outcome});
            }
            query("COMMIT");
            return {outcome, replay};
        } catch (...) {
            query("ROLLBACK");
            throw;
        }
    }
    Json read_state() override {
        auto r = query("SELECT o.scan_id,o.ticket,o.device,o.outcome,c.scan_id FROM lab_operations o LEFT "
                       "JOIN lab_claims c ON c.run_id=o.run_id AND c.scan_id=o.scan_id WHERE o.run_id=$1",
                       {run_});
        Json ops = Json::object(), claims = Json::object();
        for (int i = 0; i < PQntuples(r.get()); ++i) {
            std::string id = PQgetvalue(r.get(), i, 0), ticket = PQgetvalue(r.get(), i, 1);
            ops[id] = {{"ticket", ticket},
                       {"device", PQgetvalue(r.get(), i, 2)},
                       {"outcome", PQgetvalue(r.get(), i, 3)}};
            if (!PQgetisnull(r.get(), i, 4))
                claims[ticket] = id;
        }
        return {{"operations", ops}, {"claims", claims}};
    }
};
} // namespace
std::unique_ptr<Store> postgres_store(const std::string &dsn, const std::string &run) {
    return std::make_unique<Postgres>(dsn, run);
}
} // namespace lab
