// Entry point for standalone experiment scripts that produce CSVs for the report.
// Each experiment reads real crawl data from packages/db and writes to experiments/output/.
// Never fabricate results — fail loudly if the expected crawl data is missing (see CLAUDE.md).

console.log('No experiment selected. See docs/EXPERIMENTS.md.');
