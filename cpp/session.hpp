#pragma once
#include "flat.hpp"

namespace cubebox {
// Reduce all three historical dashboard fields in a single pass. No result
// array is needed. -1 means there has been no complete, valid window yet.
class SessionExtrema {
    FlatWindow<5> five;
    FlatWindow<12> twelve;
    double fastest5{-1}, slowest5{-1}, fastest12{-1};

public:
    void reset() {
        five.reset(5);
        twelve.reset(12);
        fastest5 = slowest5 = fastest12 = -1;
    }

    bool push(unsigned ms, unsigned penalty) {
        // Both windows have the same input domain. Rejection leaves both intact.
        const double a = five.push(ms, penalty);
        if (a == -3) return false;
        const double b = twelve.push(ms, penalty);
        if (a >= 0) {
            if (fastest5 < 0 || a < fastest5) fastest5 = a;
            if (a > slowest5) slowest5 = a;
        }
        if (b >= 0 && (fastest12 < 0 || b < fastest12)) fastest12 = b;
        return true;
    }

    double best5() const { return fastest5; }
    double worst5() const { return slowest5; }
    double best12() const { return fastest12; }
};
}
