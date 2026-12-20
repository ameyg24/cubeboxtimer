#include "fixture.hpp"
#include "reference.hpp"
#include "flat.hpp"
#include "rolling.hpp"
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>

namespace {
using Clock = std::chrono::steady_clock;
constexpr unsigned updates = 16384;
constexpr unsigned capacity = 10000;

template<class Window>
double measure(const std::vector<Solve>& input, unsigned width, std::vector<double>& out) {
    Window stream;
    if (!stream.reset(width)) std::abort();
    // Pre-fill outside the timed region. Every sample replaces a live value.
    for (unsigned i = 0; i < width; ++i) stream.push(input[i].ms, input[i].penalty);
    const auto start = Clock::now();
    for (unsigned i = 0; i < updates; ++i) {
        const auto& s = input[width + i];
        out[i] = stream.push(s.ms, s.penalty);
    }
    return std::chrono::duration<double, std::nano>(Clock::now() - start).count() / updates;
}

// Spot-check both ends and interior checkpoints against full sorting.
// This catches shared errors even if the two incremental kernels agree.
void checkRanks(const std::vector<Solve>& input, unsigned width, const std::vector<double>& out) {
    for (unsigned i : {0u, updates / 3, updates / 2, updates - 1}) {
        std::vector<unsigned> keys;
        keys.reserve(width);
        for (unsigned j = i + 1; j <= i + width; ++j) {
            const auto& s = input[j];
            keys.push_back(s.penalty == 2 ? UINT32_MAX : s.ms + 2000 * s.penalty);
        }
        if (out[i] != reference(keys)) {
            std::fprintf(stderr, "sort mismatch at width %u update %u\n", width, i);
            std::abort();
        }
    }
}

void compare(const char* label, const std::vector<Solve>& input, unsigned width) {
    std::vector<double> a(updates), b(updates), flat, avl;
    for (unsigned round = 0; round < 14; ++round) {
        auto runFlat = [&] { return measure<cubebox::FlatWindow<capacity>>(input, width, a); };
        auto runTree = [&] { return measure<cubebox::AvlWindow<capacity>>(input, width, b); };
        double f, t;
        if (round % 2) {
            f = runFlat();
            t = runTree();
        } else {
            t = runTree();
            f = runFlat();
        }
        if (a != b) {
            const auto mismatch = std::mismatch(a.begin(), a.end(), b.begin());
            std::fprintf(stderr, "%s width %u mismatch at %td\n", label, width, mismatch.first - a.begin());
            std::abort();
        }
        if (round == 0) checkRanks(input, width, a);
        if (round >= 2) {
            flat.push_back(f);
            avl.push_back(t);
        }
    }
    auto median = [](auto& times) {
        std::sort(times.begin(), times.end());
        return (times[5] + times[6]) / 2;
    };
    std::printf("%s,%u,%.2f,%.2f\n", label, width, median(flat), median(avl));
}

void sweep(const char* label, const std::vector<Solve>& data) {
    for (unsigned width : {100, 250, 500, 750, 1000, 1500, 2000, 3000, 3500, 4000, 4500, 5000, 7500, 10000})
        compare(label, data, width);
}
}

int main() {
    std::puts("pattern,width,flat_ns,avl_ns");
    auto data = history(capacity + updates);
    sweep("mixed", data);

    // A chronological trend regularly replaces an extreme with its opposite.
    for (unsigned i = 0; i < data.size(); ++i) data[i] = {8000 + i, 0};
    sweep("increasing", data);

    // Quantized times exercise equal-key eviction and tied subtree ordering.
    data = history(capacity + updates);
    for (auto& s : data) s = {8000 + (s.ms % 8) * 100, 0};
    sweep("ties", data);

    // Bursts repeatedly cross the disqualification threshold for short windows.
    data = history(capacity + updates);
    for (unsigned i = 0; i < data.size(); ++i) data[i].penalty = i % 1000 < 60 ? 2 : 0;
    sweep("dnf-bursts", data);
}
