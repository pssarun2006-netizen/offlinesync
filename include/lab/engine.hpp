#pragma once
#include <nlohmann/json.hpp>
#include <cstdint>
#include <functional>
#include <queue>
#include <string>
#include <vector>

namespace lab {
using Json = nlohmann::json;
using Tick = std::int64_t;
struct Event {
    Tick tick;
    Json data;
};
struct Transition {
    Json observation = Json::object();
    std::vector<Event> future;
};
struct Execution {
    Json trace = Json::array();
    bool limited = false;
    Tick now = 0;
};
class Engine {
    struct Item {
        Event event;
        std::uint64_t sequence;
        bool operator>(const Item &other) const;
    };
    std::priority_queue<Item, std::vector<Item>, std::greater<Item>> queue_;
    Tick now_ = 0;
    std::uint64_t next_ = 0;

  public:
    void schedule(Event event);
    Execution run(const std::function<Transition(const Event &)> &apply, int limit);
};
} // namespace lab
