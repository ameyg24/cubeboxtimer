#pragma once
#include <vector>

struct Solve { unsigned ms, penalty; };

// Same deterministic generator and draw order as scripts/rollingData.ts.
inline std::vector<Solve> history(unsigned count = 100000) {
    unsigned seed = 42;
    auto next = [&] { seed = seed * 1664525u + 1013904223u; return seed >> 8; };
    std::vector<Solve> solves(count);
    for (auto& s : solves) {
        unsigned p = next() % 100;
        s = {8000 + next() % 16000, p < 3 ? 2u : p < 10 ? 1u : 0u};
    }
    return solves;
}
