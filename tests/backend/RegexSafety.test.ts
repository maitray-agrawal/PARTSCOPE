import { describe, expect, it } from 'vitest';
import {
  compilePartNumberRegex,
  extractPartTokens,
  InvalidPartNumberRegexError,
} from '../../src/engine/LiveJiraGraphBuilder';

describe('DEF-03 (B7): ReDoS hardening in LiveJiraGraphBuilder', () => {
  it('rejects catastrophic ReDoS patterns, backreferences, lookarounds, and excessive alternations', () => {
    const hostilePatterns = [
      '((a+)+)+$',
      '(a|a?)+$',
      '(.*)*',
      '(a{1,10}){1,10}',
      '(a+)\\1',
      '(?<=a)b',
      '(?=a)b',
      'a'.repeat(5000),
      Array.from({ length: 15 }, (_, i) => `P${i}`).join('|'),
    ];
    for (const pat of hostilePatterns) {
      expect(() => compilePartNumberRegex(pat), pat.slice(0, 40)).toThrow(
        InvalidPartNumberRegexError
      );
    }
  });

  it('accepts safe part-number patterns and caps text/matches across 1,000 adversarial inputs', () => {
    const regex = compilePartNumberRegex('\\b[A-Z]{2,4}-\\d{2,6}[A-Z]?\\b');
    const excluded = new Set<string>();
    const startMs = Date.now();
    for (let i = 0; i < 1000; i += 1) {
      const text = `${'a'.repeat(5000)} BRK-204B ${'X-'.repeat(500)}`;
      const tokens = extractPartTokens(text, regex, excluded);
      expect(tokens.length).toBeLessThanOrEqual(50);
    }
    expect(Date.now() - startMs).toBeLessThan(3000);
  });
});
