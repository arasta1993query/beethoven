import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      SQLITE_DB_PATH: '/tmp/beethoven-tests/vitest-isolated.db',
    },
  },
});
