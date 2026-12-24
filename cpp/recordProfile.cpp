#include "fixture.hpp"
#include "records.hpp"
#include <cstdio>
#include <string_view>

namespace {
// Model the prior layout natively, including the strict PB comparisons
// previously performed in JavaScript. No runtime boundary in either case.
class Separate {
    cubebox::Flat windows[4];
    double marks[4]{};

public:
    void reset() {
        constexpr unsigned sizes[] = {5, 12, 50, 100};
        for (unsigned i = 0; i < 4; ++i) {
            windows[i].reset(sizes[i]);
            marks[i] = -1;
        }
    }

    int push(unsigned ms, unsigned penalty) {
        int mask = 0;
        for (unsigned i = 0; i < 4; ++i) {
            const auto value = windows[i].push(ms, penalty);
            if (value >= 0 && (marks[i] < 0 || value < marks[i])) {
                marks[i] = value;
                mask |= 1 << i;
            }
        }
        return mask;
    }

    double best(unsigned index) const { return marks[index]; }
};

template<class Engine>
int run() {
    const auto input = history();
    constexpr unsigned passes = 20;
    Engine engine;
    unsigned changes = 0;
    double checksum = 0;
    for (unsigned i = 0; i < passes; ++i) {
        engine.reset();
        for (const auto& solve : input) {
            const int mask = engine.push(solve.ms, solve.penalty);
            if (mask < 0) return 1;
            if (mask) {
                for (unsigned j = 0; j < 4; ++j) {
                    if (mask & (1 << j)) {
                        ++changes;
                        checksum += engine.best(j);
                    }
                }
            }
        }
    }
    std::printf("%zu solves, %u changes, %.17g checksum\n", input.size() * passes, changes, checksum);
    return 0;
}
} // namespace

int main(int argc, char** argv) {
    if (argc != 2) return 2;
    const std::string_view name = argv[1];
    if (name == "separate") return run<Separate>();
    if (name == "fused") return run<cubebox::RecordWindows>();
    return 2;
}
