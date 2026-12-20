#pragma once
#include <type_traits>

namespace cubebox {
// A slot is both the FIFO position and a stable tree node ID. Slot zero
// represents an empty subtree. Equal times are ordered by slot.
template<unsigned Capacity>
class AvlWindow {
    static_assert(Capacity >= 3 && Capacity <= 65535);
    // Size and node indices must both represent the full window.
    using Id = std::conditional_t<(Capacity <= 255), unsigned char, unsigned short>;
    using Sum = unsigned long long;
    static constexpr unsigned dnf = 0xffffffffu;
    struct Node {
        Sum sum;
        unsigned time;
        Id left, right, size, height;
    };
    Node nodes[Capacity + 1]{};
    Id root{}, cursor{1}, width{}, trim{};

    bool before(Id a, Id b) const {
        return nodes[a].time == nodes[b].time ? a < b : nodes[a].time < nodes[b].time;
    }

    void refresh(Id i) {
        auto& n = nodes[i];
        const auto& l = nodes[n.left];
        const auto& r = nodes[n.right];
        n.size = 1 + l.size + r.size;
        n.height = 1 + (l.height > r.height ? l.height : r.height);
        n.sum = l.sum + n.time + r.sum;
    }

    int balance(Id i) const {
        return nodes[nodes[i].left].height - nodes[nodes[i].right].height;
    }

    Id rotateLeft(Id i) {
        Id p = nodes[i].right;
        nodes[i].right = nodes[p].left;
        nodes[p].left = i;
        refresh(i);
        refresh(p);
        return p;
    }

    Id rotateRight(Id i) {
        Id p = nodes[i].left;
        nodes[i].left = nodes[p].right;
        nodes[p].right = i;
        refresh(i);
        refresh(p);
        return p;
    }

    Id repair(Id i) {
        refresh(i);
        auto& n = nodes[i];
        if (balance(i) > 1) {
            if (balance(n.left) < 0) n.left = rotateLeft(n.left);
            return rotateRight(i);
        }
        if (balance(i) < -1) {
            if (balance(n.right) > 0) n.right = rotateRight(n.right);
            return rotateLeft(i);
        }
        return i;
    }

    Id insert(Id i, Id slot) {
        if (!i) return slot;
        auto& child = before(slot, i) ? nodes[i].left : nodes[i].right;
        child = insert(child, slot);
        return repair(i);
    }

    Id erase(Id i, Id slot) {
        auto& n = nodes[i];
        if (i != slot) {
            auto& child = before(slot, i) ? n.left : n.right;
            child = erase(child, slot);
            return repair(i);
        }
        if (!n.left) return n.right;
        if (!n.right) return n.left;
        // Transplant the successor. Copying its key would break FIFO identity.
        Id next = n.right;
        while (nodes[next].left) next = nodes[next].left;
        nodes[next].right = erase(n.right, next);
        nodes[next].left = n.left;
        return repair(next);
    }

    // Sum the k smallest keys by skipping whole subtrees.
    Sum prefix(int k) const {
        Sum result = 0;
        Id i = root;
        while (k > 0) {
            const auto& n = nodes[i];
            const auto& l = nodes[n.left];
            if (k <= l.size) {
                i = n.left;
            } else {
                result += l.sum + n.time;
                k -= l.size + 1;
                i = n.right;
            }
        }
        return result;
    }

public:
    bool reset(unsigned n) {
        root = 0;
        cursor = 1;
        width = n >= 3 && n <= Capacity ? n : 0;
        trim = (width + 19) / 20;
        return width != 0;
    }

    // Penalty codes: 0 clean, 1 +2, 2 DNF. Negative results are status codes.
    double push(unsigned millis, unsigned penalty) {
        if (!width || penalty > 2 || (penalty != 2 && millis > dnf - 2001)) return -3;
        if (nodes[root].size == width) root = erase(root, cursor);
        const unsigned time = penalty == 2 ? dnf : millis + penalty * 2000;
        nodes[cursor] = {time, time, 0, 0, 1, 1};
        root = insert(root, cursor);
        cursor = cursor == width ? 1 : cursor + 1;
        if (nodes[root].size < width) return -1;
        // DNFs sort last. Check the largest retained key before division.
        const int end = width - trim;
        const Sum high = prefix(end);
        if (high - prefix(end - 1) == dnf) return -2;
        return static_cast<double>(high - prefix(trim)) / (end - trim);
    }
};

using Rolling = AvlWindow<100>;
}
