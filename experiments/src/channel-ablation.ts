import { fail } from './common.js';
// E2 needs discovery_events from all six channels; absent channels are not zero observations.
fail('E2 requires real discovery_events for every requested crawl and channel. No complete channel dataset was supplied.');
