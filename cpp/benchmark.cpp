#include "fixture.hpp"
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
using Times = std::array<unsigned, 100>;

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
        // One push can take less than one clock tick. Measure complete
        // batches and label percentiles as batch means, not individual tails.
        constexpr size_t batch = 128;
        std::vector<double> ns;
        ns.reserve(data.size() / batch);
        for (size_t first = 0; first < data.size(); first += batch) {
            const auto end = std::min(first + batch, data.size());
            auto start = Clock::now();
            for (size_t i = first; i < end; ++i)
                output[i] = w.push(data[i].ms, data[i].penalty);
            const auto elapsed = Clock::now() - start;
            if (first >= width && end - first == batch)
                ns.push_back(std::chrono::duration<double, std::nano>(elapsed).count() / batch);
        }
        if (output != reference || ns.empty()) std::abort();
        std::sort(ns.begin(), ns.end());
        auto rank = [&](size_t p) { return ns[(ns.size() * p + 99) / 100 - 1]; };
        std::printf(" | Flat batch mean ns/update (%zu pushes) p50/p95/p99 %.2f/%.2f/%.2f\n",
                    batch, rank(50), rank(95), rank(99));
    }
}
