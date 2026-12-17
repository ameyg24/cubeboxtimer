#include "rolling.hpp"
#include "flat.hpp"
#include <algorithm>
#include <array>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <numeric>
#include <vector>

using Clock = std::chrono::steady_clock;
struct Solve { unsigned ms, penalty; };
using Times = std::array<unsigned, 100>;

// Same deterministic generator and draw order as scripts/rollingData.ts.
std::vector<Solve> history() {
    unsigned seed = 42;
    auto next = [&] { seed = seed * 1664525u + 1013904223u; return seed >> 8; };
    std::vector<Solve> solves(100000);
    for (auto& s : solves) {
        unsigned p = next() % 100;
        s = {8000 + next() % 16000, p < 3 ? 2u : p < 10 ? 1u : 0u};
    }
    return solves;
}

struct FullSort {
    Times ring{}, sorted{};
    unsigned width, size{}, slot{};
    void reset(unsigned n) { width = n; size = slot = 0; }
    double push(unsigned ms, unsigned penalty) {
        unsigned value = penalty == 2 ? 0xffffffffu : ms + penalty * 2000;
        auto first = sorted.begin();
        ring[slot] = value;
        slot = slot + 1 == width ? 0 : slot + 1;
        if (size < width) ++size;
        if (size < width) return -1;
        std::copy_n(ring.begin(), width, first);
        std::sort(first, first + width);
        unsigned trim = (width + 19) / 20;
        if (sorted[width - trim - 1] == 0xffffffffu) return -2;
        return double(std::accumulate(first + trim, first + width - trim, 0ULL)) /
               (width - 2 * trim);
    }
};

template<class Window>
void replay(const std::vector<Solve>& data, unsigned width, std::vector<double>& output) {
    Window w{};
    w.reset(width);
    for (size_t i = 0; i < data.size(); ++i)
        output[i] = w.push(data[i].ms, data[i].penalty);
}

int main() {
    const auto data = history();
    std::vector<double> output(data.size()), reference(data.size());
    const std::array methods = {replay<FullSort>, replay<cubebox::Flat>,
                                replay<cubebox::Rolling>};
    std::printf("Flat/AVL state %zu/%zu bytes\n", sizeof(cubebox::Flat), sizeof(cubebox::Rolling));
    for (unsigned width : {5, 12, 50, 100}) {
        methods[0](data, width, reference);
        std::array<std::vector<double>, 3> samples;
        for (int round = 0; round < 24; ++round) {
            for (int j = 0; j < 3; ++j) {
                int i = (round + j) % 3;
                auto start = Clock::now();
                methods[i](data, width, output);
                double ms = std::chrono::duration<double, std::milli>(Clock::now()-start).count();
                if (output != reference) std::abort();
                if (round >= 3) samples[i].push_back(ms);
            }
        }
        std::printf("ao%u median ms [sort, sorted array, AVL]", width);
        for (auto& times : samples) {
            std::sort(times.begin(), times.end());
            std::printf(" %.3f", times[10]);
        }
        // Separate pass so clock reads do not distort the throughput benchmark.
        cubebox::Flat w;
        w.reset(width);
        std::vector<long long> ns;
        ns.reserve(data.size());
        for (size_t i = 0; i < data.size(); ++i) {
            auto start = Clock::now();
            output[i] = w.push(data[i].ms, data[i].penalty);
            auto elapsed = Clock::now() - start;
            if (i >= width) ns.push_back(std::chrono::duration_cast<std::chrono::nanoseconds>(elapsed).count());
        }
        if (output != reference) std::abort();
        std::sort(ns.begin(), ns.end());
        std::printf(" | Flat ns p50/p95/p99 %lld/%lld/%lld\n",
                    ns[ns.size()/2], ns[ns.size()*95/100], ns[ns.size()*99/100]);
    }
}
