#include "lab/lab.hpp"
#include <barrier>
#include <cstdlib>
#include <future>
#include <iostream>
#include <random>

using namespace lab;
namespace {
void expect(bool ok) {
    if (!ok)
        throw std::runtime_error("PostgreSQL adapter assertion failed");
}
std::string run_id() {
    return "test-" + std::to_string(std::random_device{}()) + "-" + std::to_string(std::random_device{}());
}
void race(const std::string &dsn, bool same) {
    auto id = run_id();
    auto a = postgres_store(dsn, id), b = postgres_store(dsn, id);
    std::barrier start(2);
    Operation one{"a1", "T-42", "A"}, two = same ? one : Operation{"b1", "T-42", "B"};
    auto claim = [&](Store &store, const Operation &op) {
        start.arrive_and_wait();
        return store.claim(op);
    };
    auto first = std::async(std::launch::async, claim, std::ref(*a), one);
    auto second = std::async(std::launch::async, claim, std::ref(*b), two);
    auto x = first.get(), y = second.get();
    auto state = a->read_state();
    expect(state["claims"].size() == 1 && state["operations"].size() == (same ? 1 : 2));
    if (same)
        expect(x.outcome == "won" && y.outcome == "won" && x.replayed != y.replayed);
    else
        expect((x.outcome == "won" && y.outcome == "conflict") ||
               (x.outcome == "conflict" && y.outcome == "won"));
}
} // namespace
int main() {
    auto dsn = std::getenv("LAB_PG_DSN");
    if (!dsn) {
        std::cout << "LAB_PG_DSN is unset\n";
        return 77;
    }
    try {
        MemoryStore memory;
        auto pg = postgres_store(dsn, run_id());
        Operation first{"a", "T", "A"};
        for (const auto &op : std::vector<Operation>{first, first, {"b", "T", "B"}, {"c", "X", "B"}}) {
            auto a = memory.claim(op), b = pg->claim(op);
            expect(a.outcome == b.outcome && a.replayed == b.replayed &&
                   memory.read_state() == pg->read_state());
        }
        bool rejected = false;
        try {
            pg->claim({"a", "other", "A"});
        } catch (const std::invalid_argument &) {
            rejected = true;
        }
        expect(rejected && pg->read_state() == memory.read_state());
        race(dsn, false);
        race(dsn, true);
        std::cout << "Sequential parity, lost response, rollback, distinct and identical concurrent claims "
                     "passed\n";
    } catch (const std::exception &e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
