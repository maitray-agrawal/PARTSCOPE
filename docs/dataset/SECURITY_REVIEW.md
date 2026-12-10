# Dependency and synthetic-data review

Read-only `npm audit` on 11 December 2026 reported root: 10 moderate and 2 critical; frontend: 7 moderate and 5 high. Counts are dependency-tree findings, not demonstrated exploitability. No dependency updates were made.

- Root development chain `vitest -> tinypool`: critical GHSA-5gmw-xhrv-c9v3 and GHSA-85c8-ppgw-ccpr (prototype-pollution gadgets). npm proposes a breaking Vitest 5 upgrade. Avoid untrusted test configuration and evaluate compatibility before upgrading.
- Root `vitest -> @vitest/mocker`: moderate GHSA-82fw-gwwq-j7x9 and GHSA-qxg6-89mg-rqv8. The proposed fix also requires a major Vitest upgrade.
- Forge dependency chains through `@forge/api`/`@forge/kvs` and frontend `@forge/bridge` to `@forge/manifest -> cheerio -> css-what`: moderate GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942 and GHSA-9j36-46c5-8qff. npm proposes breaking Forge dependency changes; review supported platform versions and actual input exposure before upgrading.
- Frontend `@forge/bridge -> @atlaskit/adf-schema -> prosemirror-view`: high GHSA-c8x8-7fp4-3x9w (paste handling); npm proposes a breaking bridge change. Actual exposure in this application is unverified.
- `glob` and `minimatch` transitive chains: moderate GHSA-qxr8-q827-836c, GHSA-c6wh-w8c3-cv3g, GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4. npm reports a non-force fix; assess lockfile updates and regression-test them separately.

Fixture records and references are synthetic. Avoid adding credentials, real customer or supplier records, or private engineering data. The review did not establish runtime exploitability or replace a dedicated security assessment.
