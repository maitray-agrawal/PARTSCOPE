import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(
  path.resolve(process.cwd(), 'src/frontend/src/styles/partscope.css'),
  'utf8'
);

describe('Dark-theme accent contrast guards (DEF-07)', () => {
  it('never hardcodes color: #ffffff in partscope.css', () => {
    expect(css).not.toMatch(/color:\s*#(?:fff|ffffff)\b/i);
  });

  it('uses Jira --ds-text-inverse token on all accent-filled controls', () => {
    expect(css).toMatch(
      /\.ps-btn-primary\s*\{[^}]*color:\s*var\(--ds-text-inverse,\s*#ffffff\);/s
    );
    expect(css).toMatch(
      /\.ps-skip-link\s*\{[^}]*color:\s*var\(--ds-text-inverse,\s*#ffffff\);/s
    );
    expect(css).toMatch(
      /\.ps-view-toggle__btn\[aria-pressed='true'\]\s*\{[^}]*color:\s*var\(--ds-text-inverse,\s*#ffffff\);/s
    );
    expect(css).toMatch(
      /\.ps-mode-switcher__btn\[aria-pressed='true'\]\s*\{[^}]*color:\s*var\(--ds-text-inverse,\s*#ffffff\);/s
    );
  });
});
