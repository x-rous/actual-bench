const nextJest = require('next/jest')

const createJestConfig = nextJest({
  dir: './',
})

const ignore = ['<rootDir>/.next/', '<rootDir>/.next-build/']

// The four `.test.ts` files that genuinely need a DOM: they read localStorage or
// render a hook. Everything else under `.test.ts` is pure Node logic and pays
// nothing for jsdom. Keep this list short — a new entry here is usually a sign
// the logic wants extracting out of the browser-coupled module instead.
const TS_TESTS_NEEDING_DOM = [
  '<rootDir>/src/features/budget-management/hooks/useBulkAction.test.ts',
  '<rootDir>/src/features/budget-management/lib/budgetSaveReview.test.ts',
  '<rootDir>/src/features/query/lib/savedQueriesMigration.test.ts',
  '<rootDir>/src/store/connection.test.ts',
]

const shared = {
  setupFiles: ['<rootDir>/jest.env.cjs'],
  // next/jest rewrites `@/...` in import statements through the SWC transform,
  // which does not reach the string argument of `jest.mock()` — mocking an
  // aliased module failed to resolve. Mapping it explicitly makes the alias work
  // the same way everywhere.
  moduleNameMapper: {
    // The worker spawner uses `import.meta`, which Jest cannot parse; tests give
    // the supervisor a fake worker instead. Listed before the alias so it wins
    // for both `@/lib/workers/spawnBenchWorker` and a relative import.
    '(^|/)spawnBenchWorker$': '<rootDir>/src/lib/workers/spawnBenchWorker.stub.ts',
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  testPathIgnorePatterns: ignore,
  modulePathIgnorePatterns: ignore,
}

// Two environments, routed by what a test actually needs. Component tests get a
// DOM; the ~244 pure-Node suites do not stand one up per file, which is most of
// the suite. A file can still override with an `@jest-environment` docblock.
const browser = createJestConfig({
  ...shared,
  displayName: 'browser',
  testEnvironment: 'jest-environment-jsdom',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  testMatch: ['**/*.test.tsx', ...TS_TESTS_NEEDING_DOM],
})

const node = createJestConfig({
  ...shared,
  displayName: 'node',
  testEnvironment: 'node',
  // No jest.setup.ts: every shim in it is a DOM shim, and Node 22 already has
  // structuredClone. Loading @testing-library/jest-dom into 244 pure-logic
  // suites is the cost this split exists to remove.
  testMatch: ['**/*.test.ts', '<rootDir>/jest.tmpdir.test.cjs'],
  testPathIgnorePatterns: [...ignore, ...TS_TESTS_NEEDING_DOM],
})

// TanStack Table 9 and the AI SDK ship as ES modules only. `next/jest` always leaves `node_modules` untransformed (and keeps that default whatever is
// passed in), so the pattern is replaced once the config is built, letting just these packages through the transform.
const TRANSFORMED_PACKAGES = ['@tanstack/react-table', '@tanstack/table-core', '@tanstack/react-store', '@tanstack/store', 'ai', '@ai-sdk', 'zod', '@workflow', 'eventsource-parser']
const withEsmPackages = (config) => ({
  ...config,
  transformIgnorePatterns: [
    `/node_modules/(?!(${TRANSFORMED_PACKAGES.map((name) => name.replace('/', '[/+]')).join('|')})/)`,
    '^.+\\.module\\.(css|sass|scss)$',
  ],
})

module.exports = async () => {
  const [browserConfig, nodeConfig] = (await Promise.all([browser(), node()])).map(withEsmPackages)
  return {
    projects: [browserConfig, nodeConfig],
    // Jest reads the timeout from the root config, not individual project configs.
    // Keep the intended budget above Testing Library's 5s async assertion deadline.
    testTimeout: 15000,
    // Test databases go in a folder for this run, removed at the end.
    globalSetup: '<rootDir>/jest.global-setup.cjs',
    globalTeardown: '<rootDir>/jest.global-teardown.cjs',
    // Coverage is configured at the root: with `projects`, per-project coverage
    // options are ignored.
    coverageReporters: ['text-summary', 'json-summary', 'lcov'],
    collectCoverageFrom: [
      'src/**/*.{ts,tsx}',
      '!src/**/*.test.{ts,tsx}',
      '!src/**/*.d.ts',
      '!src/types/**',
    ],
  }
}
