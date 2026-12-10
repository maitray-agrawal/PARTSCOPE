import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { App } from '../../src/frontend/src/App';

// Resolve the same React installation used by the frontend without adding a
// second React dependency to the backend package.
const frontendRequire = createRequire(new URL('../../src/frontend/package.json', import.meta.url));
const React = frontendRequire('react') as { createElement: (component: typeof App) => unknown };
const server = frontendRequire('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };

it('renders the synthetic input and an honest empty assessment state', () => {
  const html = server.renderToStaticMarkup(React.createElement(App));
  expect(html).toContain('Register an engineering change');
  expect(html).toContain('Synthetic P-204 example prefilled');
  expect(html).toContain('P-204B');
  expect(html).toContain('No assessment yet');
  expect(html).not.toContain('Create approved Jira tasks');
});
