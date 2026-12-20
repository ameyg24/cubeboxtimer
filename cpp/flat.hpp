#pragma once

namespace cubebox {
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
        if (!width || penalty > 2 || (penalty != 2 && ms > dnf - 2001)) return -3;
        const unsigned value = penalty == 2 ? dnf : ms + penalty * 2000;
        if (size == width) {
            unsigned old = lower(ring[slot]);
            --size;
            for (unsigned i = old; i < size; ++i) sorted[i] = sorted[i + 1];
        }
        unsigned pos = lower(value);
        for (unsigned i = size; i > pos; --i) sorted[i] = sorted[i - 1];
        sorted[pos] = ring[slot] = value;
        slot = slot + 1 == width ? 0 : slot + 1;
        if (++size < width) return -1;
        const unsigned trim = (width + 19) / 20;
        if (sorted[width - trim - 1] == dnf) return -2;
        unsigned long long sum = 0;
        for (unsigned i = trim; i < width - trim; ++i) sum += sorted[i];
        return double(sum) / (width - 2 * trim);
    }
};

using Flat = FlatWindow<100>;
}
