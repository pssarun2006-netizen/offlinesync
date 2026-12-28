#include "lab/admission.hpp"

extern "C" int gate_decision(int known, int owner, int used) {
    return static_cast<int>(lab::owner_decision(known, owner, used));
}
