#include "rolling.hpp"
#include "flat.hpp"
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <random>
#include <vector>

// Wide benchmark specializations must not enlarge the app's working set.
static_assert(sizeof(cubebox::Flat) == 812);
static_assert(sizeof(cubebox::Rolling) == 1624);

template<class Window>
void check() {
    Window stream;
    assert(!stream.reset(2) && !stream.reset(101));
    assert(stream.push(0, 0) == -3);
    assert(stream.reset(5));
    assert(stream.push(10, 3) == -3);
    assert(stream.push(UINT32_MAX, 1) == -3);
    assert(stream.push(0, 0) == -1);

    std::mt19937 random(42);
    for (unsigned width = 3; width <= 100; ++width) {
        assert(stream.reset(width));
        std::vector<unsigned> window;
        for (unsigned i = 0; i < 2000; ++i) {
            const unsigned p = random() % 100;
            const unsigned penalty = p < 4 ? 2 : p < 12 ? 1 : 0;
            const unsigned millis = i < 500 ? i : i < 1000 ? 1000 - i : random() % 50;
            if (window.size() == width) window.erase(window.begin());
            window.push_back(penalty == 2 ? UINT32_MAX : millis + 2000 * penalty);
            double actual = stream.push(millis, penalty);
            if (window.size() < width) {
                assert(actual == -1);
                continue;
            }
            auto sorted = window;
            std::sort(sorted.begin(), sorted.end());
            const unsigned trim = (width + 19) / 20;
            std::uint64_t sum = 0;
            for (unsigned j = trim; j < width - trim; ++j) sum += sorted[j];
            double expected = sorted[width - trim - 1] == UINT32_MAX
                ? -2.0 : double(sum) / (width - 2 * trim);
            assert(actual == expected);
        }
    }
}

int main() {
    check<cubebox::Rolling>();
    check<cubebox::Flat>();
}
