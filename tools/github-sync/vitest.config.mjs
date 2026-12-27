import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(
  new URL('../../services/web/package.json', import.meta.url),
)
const { defineConfig } = require('vitest/config')

export default defineConfig({
  root: fileURLToPath(new URL('../../', import.meta.url)),
  resolve: {
    alias: {
      '@': fileURLToPath(
        new URL('../../services/web/frontend/js', import.meta.url),
      ),
    },
  },
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'jsdom',
    include: [
      'tools/github-sync/test/*.test.tsx',
      'tools/github-sync/test/worktree.test.mjs',
      'tools/github-sync/test/account.test.mjs',
    ],
  },
})
