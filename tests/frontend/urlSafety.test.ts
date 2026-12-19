import { describe, expect, it } from 'vitest';
import { isSafeJiraUrl } from '../../src/frontend/src/utils/assessmentSelectors';

describe('DEF-02 (B5): isSafeJiraUrl enforces https and Atlassian/Jira cloud hosts', () => {
  it('rejects javascript:, data:, http:, and non-Atlassian attacker hosts', () => {
    expect(isSafeJiraUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeJiraUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeJiraUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeJiraUrl('http://one-atlas-euxm.atlassian.net/browse/KAN-1')).toBe(false);
    expect(isSafeJiraUrl('http://evil.example/phish')).toBe(false);
    expect(isSafeJiraUrl('https://evil.example/browse/KAN-1')).toBe(false);
    expect(isSafeJiraUrl('https://atlassian.net.evil.example/browse/KAN-1')).toBe(false);
    expect(isSafeJiraUrl('')).toBe(false);
    expect(isSafeJiraUrl(null)).toBe(false);
  });

  it('allows legitimate https Atlassian/Jira cloud URLs', () => {
    expect(isSafeJiraUrl('https://one-atlas-euxm.atlassian.net/browse/PSQA-1')).toBe(true);
    expect(isSafeJiraUrl('https://partscope-demo.atlassian.net/browse/KAN-1')).toBe(true);
    expect(isSafeJiraUrl('https://acme.jira.com/browse/ENG-42')).toBe(true);
  });
});
