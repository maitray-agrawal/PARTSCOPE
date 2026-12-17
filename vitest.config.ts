import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  resolve: {
    alias: {
      react: path.resolve(__dirname, 'src/frontend/node_modules/react'),
      'react-dom': path.resolve(__dirname, 'src/frontend/node_modules/react-dom'),
      '@testing-library/react': path.resolve(
        __dirname,
        'src/frontend/node_modules/@testing-library/react'
      ),
      '@testing-library/user-event': path.resolve(
        __dirname,
        'src/frontend/node_modules/@testing-library/user-event'
      ),
      '@testing-library/jest-dom': path.resolve(
        __dirname,
        'src/frontend/node_modules/@testing-library/jest-dom'
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json'],
      include: [
        'src/engine/**/*.ts',
        'src/backend/**/*.ts',
        'src/rovo/**/*.ts',
        'src/frontend/src/services/**/*.ts',
        'src/frontend/src/utils/**/*.ts',
        'src/frontend/src/screens/DecisionRoom.tsx',
      ],
      exclude: ['src/frontend/src/services/partscopeService.ts'],
      thresholds: {
        statements: 80,
        branches: 75,
        functions: 80,
        lines: 80,
      },
    },
  },
});
