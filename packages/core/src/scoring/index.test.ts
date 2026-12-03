import { describe, expect, it } from 'vitest';
import {
  prioritise,
  priorityScore,
  runAllPolicies,
  type PrioritiserInput,
} from './index.js';

const home = 'https://site.test/',
  donor = 'https://site.test/guide',
  target = 'https://site.test/target',
  a = 'https://site.test/a',
  b = 'https://site.test/b';
function input(): PrioritiserInput {
  return {
    graphInput: {
      homepageRaw: home,
      pages: [
        { id: 1, urlRaw: home },
        { id: 2, urlRaw: donor },
        { id: 3, urlRaw: target },
        { id: 4, urlRaw: a },
        { id: 5, urlRaw: b },
      ],
      links: [
        // The donor must be eligible: within 2 clicks of the homepage.
        { sourcePageId: 1, resolvedUrl: donor, domContext: 'main' },
        { sourcePageId: 1, resolvedUrl: a, domContext: 'main' },
        { sourcePageId: 1, resolvedUrl: b, domContext: 'main' },
        { sourcePageId: 4, resolvedUrl: b, domContext: 'main' },
        { sourcePageId: 5, resolvedUrl: a, domContext: 'main' },
      ],
      canonicalMap: new Map([
        [home, home],
        [donor, donor],
        [target, target],
        [a, a],
        [b, b],
      ]),
    },
    bodyTextByUrl: new Map([
      [home, 'general navigation'],
      [donor, 'technical guide deployment'],
      [target, 'technical guide configuration'],
      [a, 'other content'],
      [b, 'other content'],
    ]),
    flaggedTargets: new Set([target]),
  };
}
describe('prioritiser', () => {
  it('limits eligible, similar donors and formats recommendations', () => {
    const result = prioritise(input());
    expect(result.recommendations).toHaveLength(1);
    expect(result.recommendations[0]).toMatchObject({ donor, target });
    expect(result.top10[0]).toContain('Expected authority gain +');
  });
  it('implements the CLAUDE priority formula', () =>
    expect(priorityScore(0.1, 0.2, 1, 0.5, 'low')).toBe(0.25));
  it('calculates confidence over all six policy analyses', async () => {
    const result = await runAllPolicies(7, async (_crawlId, policyId) => ({
      policyId,
      prioritiserInput: input(),
    }));
    expect(result.recommendations[0]?.confidence).toBe(1);
  });
});
