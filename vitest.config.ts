// The suite of `pnpm test`: the unit tests of the modules (src/**/__tests__/) and the suite (test/), each file in a
// process of its own. The workers are the lanes (`--maxWorkers`, 4 by default: an engine holds up to 10 connections of the server's
// 100); a suite file runs on its worker's lane database, made afresh (test/harness/lane-database.ts). Tests and benches import
// the package by its name and get the sources through the `@revisium/source` export condition: no build needed.
// The random corpus (test/random/seed-*.test.ts) runs only with RANDOM_CORPUS=1, as the project `random`: in
// `pnpm run test:random`, `RANDOM_CORPUS=1 pnpm test` and the nightly workflow.
import { defineConfig } from 'vitest/config';

const TIMEOUT_MS = 1_200_000;

const lane = { setupFiles: ['test/harness/lane-database.ts'], globalSetup: ['test/harness/create-lanes.ts'] };
const corpus = { extends: true, test: { name: 'random', include: ['test/random/*.test.ts'], ...lane } };

export default defineConfig({
  // The conditions replace Vitest's defaults for Node (`node`, `development|production`), so those are named again.
  ssr: { resolve: { conditions: ['@revisium/source', 'node', 'development|production'] } },
  test: {
    pool: 'forks',
    maxWorkers: 4,
    testTimeout: TIMEOUT_MS,
    hookTimeout: TIMEOUT_MS,
    // `--coverage` (`pnpm run test:coverage`): the package's code, as lcov for SonarCloud (sonar-project.properties).
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/__tests__/**'],
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage',
    },
    projects: [
      { extends: true, test: { name: 'unit', include: ['src/**/__tests__/**/*.test.ts'] } },
      {
        extends: true,
        test: {
          name: 'suite',
          include: ['test/**/*.test.ts'],
          exclude: ['test/random/**'],
          ...lane,
        },
      },
      ...(process.env.RANDOM_CORPUS === '1' ? [corpus] : []),
    ],
  },
});
