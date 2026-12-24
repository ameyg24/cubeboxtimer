#pragma once
#include "flat.hpp"

namespace cubebox {
// The low four bits of push identify strictly faster averages, in the
// same order as AVERAGE_WINDOWS. The caller owns IDs and timeline order.
class RecordWindows {
    FlatWindow<5> five;
    FlatWindow<12> twelve;
    FlatWindow<50> fifty;
    FlatWindow<100> hundred;
    double marks[4]{-1, -1, -1, -1};

    int improve(unsigned index, double value) {
        if (value < 0 || (marks[index] >= 0 && value >= marks[index])) return 0;
        marks[index] = value;
        return 1 << index;
    }

public:
    void reset() {
        five.reset(5);
        twelve.reset(12);
        fifty.reset(50);
        hundred.reset(100);
        for (double& mark : marks) mark = -1;
    }

    // Reject before advancing any window. Warmup and DNF set no bits.
    int push(unsigned ms, unsigned penalty) {
        if (!validArrival(ms, penalty)) return -1;
        int mask = improve(0, five.push(ms, penalty));
        mask |= improve(1, twelve.push(ms, penalty));
        mask |= improve(2, fifty.push(ms, penalty));
        mask |= improve(3, hundred.push(ms, penalty));
        return mask;
    }

    double best(unsigned index) const { return index < 4 ? marks[index] : -1; }
};
}
