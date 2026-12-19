import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(
  path.resolve(process.cwd(), 'src/frontend/src/styles/partscope.css'),
  'utf8'
);

describe('Responsive CSS layout guards (DEF-06)', () => {
  it('collapses split layout to minmax(0, 1fr) and constrains graph wrapper width', () => {
    expect(css).toMatch(/\.ps-split-layout\s*>\s*\*\s*\{[^}]*min-width:\s*0;/s);
    expect(css).toMatch(/\.ps-graph-wrap\s*\{[^}]*min-width:\s*0;/s);
    expect(css).toMatch(/\.ps-graph-wrap\s*\{[^}]*max-width:\s*100%;/s);
    expect(css).toMatch(
      /@media\s*\(max-width:\s*960px\)\s*\{[^}]*\.ps-split-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s
    );
  });

  it('uses shrinkable minmax(0, 1fr) tracks for stepper and detail key-value grid', () => {
    expect(css).toMatch(
      /@media\s*\(max-width:\s*720px\)\s*\{[^}]*\.ps-stepper\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/s
    );
    expect(css).toMatch(
      /\.ps-detail-panel__kv\s*\{[^}]*grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\);/s
    );
    expect(css).toMatch(
      /\.ps-detail-panel__kv\s+dd\s*\{[^}]*overflow-wrap:\s*anywhere;/s
    );
  });
});
