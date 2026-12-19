import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __REVIVE_UPDATE_FEED__: JSON.stringify(''),
    __REVIVE_API_URL__: JSON.stringify('http://api.invalid'),
    __REVIVE_GATEWAY_URL__: JSON.stringify('http://gateway.invalid'),
    __REVIVE_CLIENT_FEED__: JSON.stringify('http://feed.invalid/client'),
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts', 'scripts/**/*.test.mjs'],
  },
});
