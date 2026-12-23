import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const coverage = args.length === 1 && args[0] === '--coverage';
if (args.length && !coverage) throw new Error('Only --coverage is supported.');
// Explicit passing suites: tests/temporal intentionally asserts the seeded defects.
const suites = [
  'tests/campaign/campaign.test.ts',
  'tests/detector/generator.test.ts',
  'tests/detector/detector.test.ts',
  'tests/orchestration/jobs.test.ts',
  'tests/repair/adapter.test.ts',
  'tests/repair/live-admission.test.ts',
  'tests/repair/security.test.ts',
  'tests/repair/workflow.test.ts',
  'tests/verification/auth.test.ts',
  'tests/supervisor/recovery.test.ts',
  'tests/dashboard/dashboard.test.ts',
  'tests/dashboard/source-compare.test.mjs',
  'tests/quality/sonar.test.ts',
  'tests/night-watch/watch.test.ts',
  'tests/mission/mission.test.ts',
  'tests/mission/iso-week.test.ts',
  'tests/mission/temporal-backlog.test.ts'
];
const destination = 'coverage/lcov.info';
if (coverage) mkdirSync('coverage', { recursive: true });
const flags = coverage ? ['--experimental-test-coverage', '--test-coverage-include=src/**/*.ts',
  '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=lcov', `--test-reporter-destination=${destination}`] : [];
const run = spawnSync(process.execPath, [...flags, '--import', 'tsx', '--test', '--test-concurrency=1', ...suites], {
  stdio: 'inherit', env: { ...process.env, TSX_DISABLE_CACHE: '1' }
});
if (run.error) throw run.error;
if (run.status !== 0) process.exitCode = run.status ?? 1;
else if (coverage) {
  // Keep paths portable for the scanner, and fail if Node did not attribute coverage to the TypeScript sources.
  const lcov = readFileSync(destination, 'utf8').replace(/^SF:[^\r\n]+/gm, line => line.replaceAll('\\', '/'));
  if (!/^SF:src\/temporal\/detector\.ts\r?$/m.test(lcov) || !/^LH:[1-9]\d*\r?$/m.test(lcov)) throw new Error('TypeScript LCOV data is missing.');
  writeFileSync(destination, lcov);
}
