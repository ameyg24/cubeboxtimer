#include "flat.hpp"
#include "session.hpp"

static cubebox::Flat stream;

extern "C" int reset(unsigned width) { return stream.reset(width); }
extern "C" double push(unsigned millis, unsigned penalty) { return stream.push(millis, penalty); }

static cubebox::SessionExtrema session;

extern "C" void resetSession() { session.reset(); }
extern "C" int pushSession(unsigned ms, unsigned penalty) { return session.push(ms, penalty); }
extern "C" double best5() { return session.best5(); }
extern "C" double worst5() { return session.worst5(); }
extern "C" double best12() { return session.best12(); }
