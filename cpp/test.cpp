#include "rolling.hpp"
#include "flat.hpp"
#include "session.hpp"
#include "records.hpp"
#include "fixture.hpp"
#include "reference.hpp"
#include <cassert>
#include <cstdint>
#include <random>
#include <vector>

// Wide benchmark specializations must not enlarge the app's working set.
static_assert(sizeof(cubebox::RecordWindows) == 1416);
static_assert(sizeof(cubebox::SessionExtrema) == 184);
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
            assert(actual == reference(window));
        }
    }
}

void exhaustive() {
    cubebox::Flat stream;
    // Every sequence of seven keys from {0, 1, 2, DNF}, including ties.
    for (unsigned code = 0; code < (1u << 14); ++code) {
        stream.reset(5);
        std::vector<unsigned> ring(5);
        for (unsigned i = 0; i < 7; ++i) {
            unsigned key = (code >> (2 * i)) & 3;
            ring[i % 5] = key == 3 ? UINT32_MAX : key;
            double actual = stream.push(key, key == 3 ? 2 : 0);
            assert(actual == (i < 4 ? -1 : reference(ring)));
        }
    }
}

void extremeShifts() {
    cubebox::Flat stream;
    stream.reset(100);
    std::vector<unsigned> ring(100);
    for (unsigned i = 0; i < 1000; ++i) {
        const unsigned key = (i / 100) % 2 ? 2000 - i : i;
        ring[i % 100] = key;
        double actual = stream.push(key, 0);
        if (i >= 99) assert(actual == reference(ring));
    }
}

void equivalentTimes() {
    cubebox::Flat stream;
    stream.reset(5);
    for (unsigned key : {3000, 4000, 5000, 6000, 7000}) stream.push(key, 0);
    assert(stream.push(1000, 1) == 5000);
    assert(stream.push(8000, 0) == 6000);
    assert(stream.push(3000, 1) == 6000);
    assert(stream.push(9000, 0) == 20000.0 / 3);
}

template<class Window>
void invalidArrival() {
    Window stream;
    stream.reset(3);
    for (unsigned key : {100, 200, 300}) stream.push(key, 0);
    assert(stream.push(1, 9) == -3);
    assert(stream.push(UINT32_MAX - 2000, 1) == -3);
    assert(stream.push(400, 0) == 300);
    assert(stream.push(500, 0) == 400);
    assert(!stream.reset(0));
    assert(stream.push(600, 0) == -3);
}

template<unsigned Width>
void indexBoundary() {
    cubebox::AvlWindow<Width> stream;
    assert(!stream.reset(Width + 1));
    assert(stream.reset(Width));
    std::vector<unsigned> ring(Width);
    for (unsigned i = 0; i < Width * 3; ++i) {
        const unsigned key = (i * 97) % 73;
        ring[i % Width] = key;
        double actual = stream.push(key, 0);
        if (i + 1 >= Width) assert(actual == reference(ring));
    }
}

void wideReplay() {
    cubebox::FlatWindow<10000> flat;
    cubebox::AvlWindow<10000> tree;
    std::mt19937 random(19);
    for (unsigned width : {500, 1000, 4000, 10000}) {
        assert(flat.reset(width) && tree.reset(width));
        std::vector<unsigned> ring(width);
        for (unsigned i = 0; i < 30000; ++i) {
            unsigned key = random() % 20000;
            unsigned p = random() % 100;
            unsigned penalty = p < 3 ? 2 : p < 10 ? 1 : 0;
            ring[i % width] = penalty == 2 ? UINT32_MAX : key + penalty * 2000;
            double actual = flat.push(key, penalty);
            assert(actual == tree.push(key, penalty));
            if (i + 1 < width) assert(actual == -1);
            else if (i % 997 == 0 || i + 1 == width) assert(actual == reference(ring));
        }
    }
}

template<class Window>
void trimBoundary() {
    Window stream;
    for (unsigned width : {1000, 1001}) {
        stream.reset(width);
        for (unsigned i = 0; i < width; ++i) stream.push(10000, 0);
        unsigned allowed = width == 1000 ? 50 : 51;
        for (unsigned i = 0; i < allowed; ++i) assert(stream.push(0, 2) == 10000);
        assert(stream.push(0, 2) == -2);
        for (unsigned i = allowed + 1; i < width; ++i) assert(stream.push(10000, 0) == -2);
        assert(stream.push(10000, 0) == 10000);
    }
}

template<class Window>
void maxCapacity() {
    static Window stream;
    assert(stream.reset(65535));
    const unsigned first = UINT32_MAX - 100000;
    for (unsigned i = 0; i < 65535; ++i) {
        const double value = stream.push(first + i, 1);
        assert(value == (i == 65534 ? double(first + 32767 + 2000) : -1.0));
    }
    assert(stream.push(first + 65535, 1) == double(first + 32768 + 2000));
}

void sessionReset() {
    cubebox::SessionExtrema stats;
    assert(!stats.push(5, 0));
    for (unsigned time : {0, 10000, 1}) {
        stats.reset();
        assert(stats.best5() == -1 && stats.worst5() == -1 && stats.best12() == -1);
        for (int i = 1; i <= 12; ++i) {
            assert(stats.push(time, 0));
            assert(stats.best5() == (i < 5 ? -1.0 : double(time)));
            assert(stats.worst5() == stats.best5());
            assert(stats.best12() == (i < 12 ? -1.0 : double(time)));
        }
    }
}

void sessionReplay() {
    cubebox::SessionExtrema stats;
    stats.reset();
    std::mt19937 rng(42);
    std::vector<unsigned> five(5), twelve(12);
    double low = -1, high = -1, longLow = -1;
    for (unsigned i = 0; i < 100000; ++i) {
        const unsigned p = rng() % 100;
        const unsigned penalty = p < 3 ? 2 : p < 10 ? 1 : 0;
        const unsigned ms = rng() % 16000 + 8000;
        const unsigned key = penalty == 2 ? UINT32_MAX : ms + penalty * 2000;
        five[i % 5] = twelve[i % 12] = key;
        assert(stats.push(ms, penalty));
        if (i >= 4) {
            const double value = reference(five);
            if (value >= 0) {
                low = low < 0 ? value : std::min(low, value);
                high = std::max(high, value);
            }
        }
        if (i >= 11) {
            const double value = reference(twelve);
            if (value >= 0) longLow = longLow < 0 ? value : std::min(longLow, value);
        }
        assert(stats.best5() == low && stats.worst5() == high && stats.best12() == longLow);
    }
}

void sessionRejection() {
    cubebox::SessionExtrema stats;
    stats.reset();
    for (int i = 0; i < 11; ++i) assert(stats.push(1000, 0));
    assert(!stats.push(1, 3));
    assert(!stats.push(UINT32_MAX - 2000, 1));
    assert(stats.best12() == -1);
    assert(stats.push(1000, 1));
    assert(stats.best12() == 1000);
    assert(stats.push(3000, 0));
    assert(stats.worst5() == 5000.0 / 3);
}

void sessionDnfRecovery() {
    cubebox::SessionExtrema stats;
    stats.reset();
    for (int i = 0; i < 12; ++i) assert(stats.push(0, 2));
    assert(stats.best5() == -1 && stats.worst5() == -1 && stats.best12() == -1);
    for (int i = 0; i < 11; ++i) assert(stats.push(UINT32_MAX - 2001, 1));
    const double expected = UINT32_MAX - 1;
    assert(stats.best5() == expected && stats.worst5() == expected && stats.best12() == expected);
    for (int i = 0; i < 12; ++i) assert(stats.push(0, 2));
    assert(stats.best5() == expected && stats.worst5() == expected && stats.best12() == expected);
}

void recordReplay() {
    cubebox::RecordWindows stream;
    stream.reset();
    constexpr unsigned widths[] = {5, 12, 50, 100};
    double best[] = {-1, -1, -1, -1};
    std::vector<unsigned> input;
    for (const auto& s : history()) {
        input.push_back(s.penalty == 2 ? UINT32_MAX : s.ms + s.penalty * 2000);
        int expected = 0;
        for (unsigned i = 0; i < 4; ++i) {
            if (input.size() < widths[i]) continue;
            const double value = reference({input.end() - widths[i], input.end()});
            if (value >= 0 && (best[i] < 0 || value < best[i])) {
                best[i] = value;
                expected |= 1 << i;
            }
        }
        assert(stream.push(s.ms, s.penalty) == expected);
        for (unsigned i = 0; i < 4; ++i) assert(stream.best(i) == best[i]);
    }
}

void recordBoundaries() {
    cubebox::RecordWindows stream;
    stream.reset();
    for (unsigned i = 1; i <= 105; ++i) {
        const int expected = (i >= 5) + 2 * (i >= 12) + 4 * (i >= 50) + 8 * (i >= 100);
        assert(stream.push(10000 - i, 0) == expected);
    }
    stream.reset();
    for (unsigned i = 0; i < 4; ++i) assert(stream.best(i) == -1);
    assert(stream.best(4) == -1 && stream.best(UINT32_MAX) == -1);
    for (unsigned i = 1; i <= 220; ++i) {
        const int expected = (i == 5) + 2 * (i == 12) + 4 * (i == 50) + 8 * (i == 100);
        assert(stream.push(i % 2 ? 8000 : 10000, i % 2) == expected);
    }
}

void recordRejection() {
    cubebox::RecordWindows stream;
    stream.reset();
    for (unsigned i = 0; i < 99; ++i) {
        assert(stream.push(11000, 0) >= 0);
        assert(stream.push(0, 3) == -1);
        assert(stream.push(UINT32_MAX - 2000, 1) == -1);
    }
    assert(stream.best(3) == -1);
    assert(stream.push(11000, 0) == 8);
    for (unsigned i = 0; i < 4; ++i) assert(stream.best(i) == 11000);
}

void recordDnf() {
    cubebox::RecordWindows stream;
    stream.reset();
    for (unsigned i = 0; i < 100; ++i) assert(stream.push(UINT32_MAX, 2) == 0);
    for (unsigned i = 1; i <= 100; ++i) {
        const int expected = (i == 4) + 2 * (i == 11) + 4 * (i == 47) + 8 * (i == 95);
        assert(stream.push(UINT32_MAX - 2001, 1) == expected);
    }
    for (unsigned i = 0; i < 4; ++i) assert(stream.best(i) == UINT32_MAX - 1);
}

void recordRewind() {
    const auto solves = history(550);
    for (unsigned cut : {0u, 4u, 5u, 11u, 12u, 49u, 50u, 99u, 100u, 420u}) {
        cubebox::RecordWindows uninterrupted, restored;
        uninterrupted.reset();
        for (unsigned i = 0; i < cut; ++i) uninterrupted.push(solves[i].ms, solves[i].penalty);
        restored.reset(uninterrupted.best(0), uninterrupted.best(1),
                       uninterrupted.best(2), uninterrupted.best(3));
        for (unsigned distance = std::min(cut, 99u); distance; --distance) {
            const auto s = solves[cut - distance];
            assert(restored.seed(s.ms, s.penalty, distance));
        }
        for (unsigned i = cut; i < solves.size(); ++i) {
            const auto s = solves[i];
            assert(restored.push(s.ms, s.penalty) == uninterrupted.push(s.ms, s.penalty));
            for (unsigned j = 0; j < 4; ++j) assert(restored.best(j) == uninterrupted.best(j));
        }
    }
}

void recordSeedValidation() {
    cubebox::RecordWindows stream;
    stream.reset(0, 1, 2, 3);
    assert(!stream.seed(0, 0, 0));
    assert(!stream.seed(0, 0, 100));
    assert(!stream.seed(UINT32_MAX, 0, 3));
    assert(!stream.seed(1, 3, 1));
    for (unsigned i = 99; i; --i) assert(stream.seed(5000, 0, i));
    assert(stream.push(5000, 0) == 0);
    for (unsigned i = 0; i < 4; ++i) assert(stream.best(i) == i);
}

int main() {
    recordSeedValidation();
    recordRewind();
    recordDnf();
    recordRejection();
    recordBoundaries();
    recordReplay();
    sessionDnfRecovery();
    sessionRejection();
    sessionReplay();
    sessionReset();
    check<cubebox::Rolling>();
    check<cubebox::Flat>();
    exhaustive();
    extremeShifts();
    equivalentTimes();
    invalidArrival<cubebox::Flat>();
    invalidArrival<cubebox::Rolling>();
    indexBoundary<255>();
    indexBoundary<256>();
    wideReplay();
    trimBoundary<cubebox::FlatWindow<1001>>();
    trimBoundary<cubebox::AvlWindow<1001>>();
    maxCapacity<cubebox::FlatWindow<65535>>();
    maxCapacity<cubebox::AvlWindow<65535>>();
}
