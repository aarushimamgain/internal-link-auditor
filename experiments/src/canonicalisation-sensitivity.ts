import { fail } from './common.js';
// E1 deliberately refuses partial policy coverage: pairwise comparisons require six runs/site.
fail('E1 requires persisted analysis_runs and page_metrics for all P0-P5 policies per selected crawl. Run graph analysis for every policy first.');
