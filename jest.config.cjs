// ESM-only packages under jsdom (test-only); see transform below.
const ESM_DEPS = '@exodus/bytes|tough-cookie|parse5|entities|lru-cache|css-tree|@bramus|@asamuzakjp|@csstools';

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/lib/__tests__', '<rootDir>/src'],
  testMatch: ['**/*.test.ts'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      useESM: true,
    }],
    // jsdom 27+ depends on ESM-only packages, and Jest's CommonJS runtime
    // can't require() ESM. Compile those (listed in ESM_DEPS) to CJS.
    [`^.+/node_modules/(${ESM_DEPS})/.+\\.m?js$`]: ['ts-jest', {}],
  },
  moduleNameMapper: {
    '^~/(.*)$': '<rootDir>/src/$1',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  extensionsToTreatAsEsm: ['.ts'],
  transformIgnorePatterns: [
    `node_modules/(?!(mime|remotestoragejs|${ESM_DEPS})/)`,
  ],
  setupFilesAfterEnv: ['<rootDir>/lib/__tests__/setup.js'],
  testTimeout: 10000,
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  testEnvironmentOptions: {
    customExportConditions: ['node', 'node-addons'],
  },
};
