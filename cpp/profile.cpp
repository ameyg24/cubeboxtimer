#include "fixture.hpp"
#include "flat.hpp"
#include "rolling.hpp"
#include <cstdio>
#include <string_view>

#ifdef CUBEBOX_BASELINE
namespace baseline {
#include "baseline.hpp"
}
#endif

// One implementation per process so external counters cover the same work.
template<class Window>
int exercise() {
    constexpr unsigned passes = 20;
    const auto solves = history();
    Window stream;
    double checksum = 0;
    for (unsigned i = 0; i < passes; ++i) {
        stream.reset(100);
        for (const auto& s : solves) checksum += stream.push(s.ms, s.penalty);
    }
    std::printf("%zu updates, %.17g checksum\n", passes * solves.size(), checksum);
    return 0;
}

int main(int argc, char** argv) {
    if (argc != 2) return 2;
    const std::string_view name = argv[1];
    if (name == "flat") return exercise<cubebox::Flat>();
    if (name == "avl") return exercise<cubebox::Rolling>();
#ifdef CUBEBOX_BASELINE
    if (name == "baseline") return exercise<baseline::cubebox::Flat>();
#endif
    return 2;
}
