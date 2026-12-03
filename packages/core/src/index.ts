// Shared domain logic: canonicalisation, graph construction, scoring.
// See CLAUDE.md for the architectural rule this package exists to enforce:
// canonicalisation is a pure function over stored rows, never applied at crawl time.

export * from './canonicalisation/index.js';
export * from './graph/index.js';
export * from './scoring/index.js';
export * from './crawl/index.js';
export * from './analysis/index.js';
