#include "lab/engine.hpp"
#include <tuple>
#include <stdexcept>

namespace lab {
bool Engine::Item::operator>(const Item &other) const {
    return std::tie(event.tick, sequence) > std::tie(other.event.tick, other.sequence);
}
void Engine::schedule(Event event) {
    if (event.tick < now_)
        throw std::invalid_argument("Cannot schedule an event in the past");
    queue_.push({std::move(event), next_++});
}
Execution Engine::run(const std::function<Transition(const Event &)> &apply, int limit) {
    if (limit < 1)
        throw std::invalid_argument("Step limit must be positive");
    Execution result;
    while (!queue_.empty() && result.trace.size() < static_cast<std::size_t>(limit)) {
        auto item = queue_.top();
        queue_.pop();
        now_ = item.event.tick;
        auto transition = apply(item.event);
        auto row = item.event.data;
        row.update(transition.observation);
        row["tick"] = now_;
        row["sequence"] = item.sequence;
        result.trace.push_back(std::move(row));
        for (auto &event : transition.future)
            schedule(std::move(event));
    }
    result.limited = !queue_.empty();
    result.now = now_;
    return result;
}
} // namespace lab
