# PARTSCOPE

> **One supplier change. Every engineering dependency. One evidence-backed decision.**

**Release:** production v2.2.0 (Runs on Atlassian eligible)

PARTSCOPE is a Jira Cloud and Atlassian Rovo app for automotive engineering teams, release managers, and supplier quality leads who need to assess what breaks when a supplier discontinues or replaces a part. Instead of manually piecing together tickets, links, and outdated test notes across spreadsheets and email, engineers register a supplier part change, map its downstream components, vehicle variants, specifications, validation procedures, and quality investigations, surface missing, outdated, or conflicting evidence gaps, and turn findings into human-approved Jira remediation tasks.

---

## Try It in 60 Seconds

1. **Ask Rovo on a cold start:** Open **Ask Rovo**, select **PARTSCOPE Change Analyst**, and click a conversation starter (for example, summarize affected vehicle variants and specs for EC-P204-P204B, or list evidence gaps for P-204). It answers immediately using the built-in synthetic demo without creating any data.
2. **Open the app:** In Jira, go to **Apps → PARTSCOPE** (or open **PARTSCOPE** in a project sidebar).
3. **Run the built-in demo:** Choose **DEMO (Seeded Data)**, click **Fill P-204 → P-204B example**, and run the analysis to inspect 8 downstream findings and 4 evidence gaps (including an unresolved reference). Try **Fill P-999 → P-999B** to see a clean zero-impact result.
4. **Scan a disposable Jira project:** Switch to **LIVE Jira Project**, select a disposable test project, and either scan existing issues or click **Create sample engineering data** (confirmation dialog first; creates up to 10 labeled sample issues). Click **Scan and analyze now**, then ask Rovo what is affected and where evidence is missing. You can remove the sample issues afterward in Jira by filtering for the project's displayed sample label.
5. **Approve and create tasks:** Open **Decision Room**, enter a disposable target Jira project key, propose remediation tasks, confirm human approval (zero issues created yet), and separately confirm **Create Jira Tasks**.

If Rovo is not enabled on your Jira site, click **Preview Rovo Context** in **Decision Room** to inspect the exact read-only context the agent receives.

![PARTSCOPE Overview](docs/assets/screenshots/01-overview.jpg)

---

## How the Agent and the App Work Together

PARTSCOPE separates deterministic analysis, AI explanation, and human decision-making:

```mermaid
flowchart LR
    SC["Supplier Change"] --> DE["Deterministic Impact Engine"]
    DE --> EE["Evidence & Gap Check"]
    EE --> UI["Explorer, Matrix & Decision Room"]
    UI --> HD["Human Approval Gate"]
    HD --> JR["Jira Remediation Tasks"]
    EE -. "Read-only summary" .-> RA["PARTSCOPE Change Analyst (Rovo)"]
    HD -. "Read-only summary" .-> RA
```

- **Deterministic app engine:** Validates inputs, traverses dependency paths, detects cycles, counts alternate paths, and flags evidence gaps consistently without relying on an LLM.
- **PARTSCOPE Change Analyst (Rovo):** Grounded strictly by three read-only actions—assessment context, evidence details, and remediation summary. It explains findings, gaps, and priorities in plain language using real Jira issue links when available.
- **Human-controlled writes:** The agent cannot approve proposals, reject tasks, or create Jira issues. Every write happens inside the app only after explicit human confirmation in a modal dialog.

| Screen | What It Shows | Capture |
|---|---|---|
| Engineering Cockpit | Registered LIVE and DEMO changes, mode badges, and rollup KPIs | [View capture](docs/assets/screenshots/02-engineering-cockpit.jpg) |
| Impact Explorer | Dependency graph, list view, priority queue, and Jira citations | [View capture](docs/assets/screenshots/03-impact-explorer.jpg) |
| Evidence Matrix | Evidence status filters, gap counts, and read-only provenance drawer | [View capture](docs/assets/screenshots/04-evidence-matrix.jpg) |
| Decision Room | Target project validation, approval modal, task creation, and Rovo preview | [View capture](docs/assets/screenshots/05-decision-room.jpg) |
| Rovo Change Analyst | Read-only chat explanation grounded in assessment and evidence actions | [View capture](docs/assets/screenshots/06-rovo-change-analyst.jpg) |

Each screen shows an explicit LIVE or DEMO badge so reviewers always know whether findings come from Jira or synthetic seed data.

---

## What Is Real and What Is Demo Data

PARTSCOPE keeps live workspace data and synthetic demonstration data explicitly separated and badged everywhere:

- **LIVE Jira Project mode (real):** Reads your accessible Jira projects and issues through Jira Cloud REST API v3, using your issue links, components, labels, fix versions, and optional part-number text matching. Evidence statuses in LIVE mode are inferred heuristically from Jira ticket metadata (links, update dates, labels, descriptions) and always need human review.
- **Confirmed in Jira label (important distinction):** A link labeled **Confirmed in Jira (explicit dependency link)** reflects a recorded Jira dependency relationship (such as blocks, depends on, or replaces). It is not proof of physical or safety engineering dependency—an engineer must still review it. Generic links such as relates to or duplicates are kept as neutral, potential associations.
- **DEMO (Seeded Data) mode (synthetic):** Uses the bundled fictional dataset in [data/fixtures/p204-change-dataset.json](data/fixtures/p204-change-dataset.json) so judges can reproduce the P-204 → P-204B scenario right away with zero workspace writes. Every component, vehicle variant, specification, validation procedure, quality investigation, and evidence record in it is fictional synthetic data. The optional sample-data button in LIVE mode also creates clearly labeled fictional issues in a disposable project only after confirmation.

---

## Safety Model

- **Human approval gate:** Approving remediation tasks creates zero Jira issues; issue creation requires a separate confirmed step and checks that the caller is the recorded approver.
- **Caller identity:** Every resolver and Rovo action reads the authenticated Atlassian caller identity from the Forge runtime context and ignores any spoofed identity fields in user or model input.
- **Issue-level visibility:** LIVE reads, assessments, evidence records, remediation proposals, mutations, and Rovo lookups re-check Jira project access and per-issue visibility as the calling user, failing closed when access cannot be verified.
- **Read-only agent:** Rovo exposes only three read-only GET actions, strips reviewer account IDs, and has zero mutation or Jira-creation tools.
- **Bounded responses:** Live scans, visibility checks, stored assessments, and Rovo payloads enforce explicit size, timeout, and item caps so requests degrade cleanly instead of hanging or exceeding platform limits.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [SECURITY.md](SECURITY.md) for architecture and security details.

---

## Known Limitations

- LIVE mode connects to Jira Cloud REST API v3 only; external PLM, ERP, and CAD databases are not yet connected.
- LIVE evidence statuses are inferred from Jira metadata and require human confirmation, and generic issue links cannot prove engineering dependency.
- Live project scans cap at 500 issues by default (up to 1,000 configurable) and compact large stored assessments to stay within Forge storage limits.
- Default part-number matching targets uppercase ASCII hyphenated codes; unusual delimiters or Unicode part codes rely on explicit Jira issue links or custom configuration.
- Clean-tenant judge installs and two-user issue-security runtime checks are tracked separately from mocked automated tests.

Full list: [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md).

---

## Local Setup

Requires Node.js 24, npm 10+, and the Atlassian Forge CLI.

```powershell
git clone https://github.com/maitray-agrawal/PARTSCOPE.git
cd PARTSCOPE
npm ci
npm --prefix src/frontend ci
npm test
npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for pull request checks and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for system boundaries.

To install the hosted release on a Jira site, use the Sharing with anyone installation link from the Atlassian Developer Console for this app.

---

## Team

- **Maitray Agrawal** — Technical Lead (Forge architecture, backend services, impact and evidence engines, Rovo, Jira integration, release engineering)
- **Anjali Kumari** — Frontend and User Experience (Custom UI screens, accessible components, frontend tests)
- **Satwik Jaiswal** — Dataset Engineering and Data Integration (synthetic P-204 dataset, alternate paths, fixture validation)
