#pragma once
#include <algorithm>
#include <cstdint>
#include <vector>

// Independent full-sort oracle. The input is one complete window.
inline double reference(std::vector<unsigned> sorted) {
    std::sort(sorted.begin(), sorted.end());
    const auto trim = (sorted.size() + 19) / 20;
    if (sorted[sorted.size() - trim - 1] == UINT32_MAX) return -2;
    std::uint64_t sum = 0;
    for (auto i = trim; i < sorted.size() - trim; ++i) sum += sorted[i];
    return double(sum) / (sorted.size() - 2 * trim);
}
