#pragma once

namespace cubebox {
// A DNF ignores its raw duration. All other keys need +2 headroom
// and must remain strictly below the DNF sentinel.
constexpr bool validArrival(unsigned ms, unsigned penalty) {
    return penalty <= 2 && (penalty == 2 || ms <= 0xffffffffu - 2001);
}

// Contiguous alternative for short windows. Equal keys are interchangeable.
template<unsigned Capacity>
class FlatWindow {
    static_assert(Capacity >= 3 && Capacity <= 65535);
    unsigned ring[Capacity]{}, sorted[Capacity]{};
    unsigned width{}, slot{}, size{};

    unsigned lower(unsigned value) const {
        unsigned lo = 0, hi = size;
        while (lo < hi) {
            unsigned mid = (lo + hi) / 2;
            if (sorted[mid] < value) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

public:
    bool reset(unsigned n) {
        slot = size = 0;
        width = n >= 3 && n <= Capacity ? n : 0;
        return width != 0;
    }

    double push(unsigned ms, unsigned penalty) {
        constexpr unsigned dnf = 0xffffffffu;
        if (!width || !validArrival(ms, penalty)) return -3;
        const unsigned value = penalty == 2 ? dnf : ms + penalty * 2000;
        if (size < width) {
            const unsigned pos = lower(value);
            for (unsigned i = size; i > pos; --i) sorted[i] = sorted[i - 1];
            sorted[pos] = value;
            ++size;
        } else if (ring[slot] != value) {
            // Locate both ranks before eviction. Only the intervening keys
            // move. A rightward insertion loses one index on removal.
            const unsigned old = lower(ring[slot]);
            const unsigned pos = lower(value);
            if (old < pos) {
                for (unsigned i = old; i + 1 < pos; ++i) sorted[i] = sorted[i + 1];
                sorted[pos - 1] = value;
            } else {
                for (unsigned i = old; i > pos; --i) sorted[i] = sorted[i - 1];
                sorted[pos] = value;
            }
        }
        ring[slot] = value;
        slot = slot + 1 == width ? 0 : slot + 1;
        if (size < width) return -1;
        const unsigned trim = (width + 19) / 20;
        if (sorted[width - trim - 1] == dnf) return -2;
        unsigned long long sum = 0;
        for (unsigned i = trim; i < width - trim; ++i) sum += sorted[i];
        return double(sum) / (width - 2 * trim);
    }
};

using Flat = FlatWindow<100>;
}
