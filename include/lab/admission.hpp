#pragma once

namespace lab {
enum class EntryDecision { admit, unknown, redirect, used };

// All state inputs are read inside the device's admission transaction.
constexpr EntryDecision owner_decision(bool known, bool owner, bool previously_used) {
    if (!known)
        return EntryDecision::unknown;
    if (!owner)
        return EntryDecision::redirect;
    if (previously_used)
        return EntryDecision::used;
    return EntryDecision::admit;
}
} // namespace lab
