import { fail } from './common.js';
// This must compare dated pairs, never two arbitrary crawls of a domain.
fail('E4 requires two completed crawls of the same site exactly 14 days apart, each with persisted fix recommendations.');
