#include "flat.hpp"

static cubebox::Flat stream;

extern "C" int reset(unsigned width) { return stream.reset(width); }
extern "C" double push(unsigned millis, unsigned penalty) { return stream.push(millis, penalty); }
