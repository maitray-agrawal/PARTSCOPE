import { useRef, useState, type FormEvent } from 'react';
import type { ApiResponse, RegisterChangeRequest } from '../../shared/api';
import type { Assessment, EngineeringChange, RemediationProposal } from '../../shared/types';
import { partscopeApi } from './api/forgeClient';
import './app.css';

const example: RegisterChangeRequest = { changeReference: 'SYN-PCN-204', supplier: 'Fictional Supplier', oldComponentId: 'P-204', proposedComponentId: 'P-204B', summary: 'Discontinued connector; replacement requires engineering review.', projectKey: 'PART' };
function unwrap<T>(response: ApiResponse<T>): T {
  if (!response.ok || !response.data) throw new Error(response.error?.message ?? 'Service returned no result.');
  return response.data;
}
export function App() {
  const [form, setForm] = useState<RegisterChangeRequest>(example);
  const [change, setChange] = useState<EngineeringChange | null>(null);
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [proposal, setProposal] = useState<RemediationProposal | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  async function action(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Request failed.'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void action(async () => {
      setChange(null); setAssessment(null); setProposal(null); setSelected(null);
      const registered = unwrap(await partscopeApi.registerChange(form)).change;
      setChange(registered);
      const result = unwrap(await partscopeApi.analyzeChange({ changeId: registered.id }));
      setChange(result.change); setAssessment(result.assessment);
    });
  }
  const chosen = assessment?.findings.find(f => f.nodeId === selected) ?? assessment?.findings[0];
  const update = (key: keyof RegisterChangeRequest, value: string) => setForm({ ...form, [key]: value });
  return <main className="shell">
    <header className="top"><div><span className="brand">PARTSCOPE</span><span className="subbrand"> / Engineering change intelligence</span></div><span className="eyebrow">FORGE WORKSPACE</span></header>
    <div className="heading"><div><p className="eyebrow">ENGINEERING CHANGE WORKSPACE</p><h1>Understand impact before change</h1><p>Trace dependencies, inspect evidence and coordinate engineering review.</p></div><aside>Decision support only · substitutions require qualified engineering approval.</aside></div>
    {error && <div className="error" role="alert"><strong>Request could not be completed.</strong> {error}</div>}
    <section className="panel"><div className="section-head"><div><p className="eyebrow">01 / CHANGE INPUT</p><h2>Register an engineering change</h2></div><span className="muted">Synthetic P-204 example prefilled</span></div>
      <form onSubmit={submit}><div className="form-grid">{([['changeReference','Change reference'],['supplier','Supplier'],['oldComponentId','Existing component'],['proposedComponentId','Proposed replacement'],['projectKey','Jira project key']] as const).map(([key,label]) => <label key={key}>{label}<input value={form[key] ?? ''} required={key !== 'projectKey'} onChange={e => update(key,e.target.value)} /></label>)}<label className="wide">Reason / summary<textarea required value={form.summary} onChange={e => update('summary',e.target.value)} /></label></div><div className="actions"><button disabled={busy} type="submit">{busy ? 'Working…' : 'Register and analyze'}</button>{change && !assessment && <button type="button" className="secondary" disabled={busy} onClick={() => void action(async () => { const result = unwrap(await partscopeApi.analyzeChange({ changeId: change.id })); setChange(result.change); setAssessment(result.assessment); })}>Retry analysis</button>}</div></form>
    </section>
    {!assessment ? <section className="empty"><h2>No assessment yet</h2><p>Register a change to calculate downstream impact using the active dataset.</p></section> : <>
      <section className="panel"><div className="section-head"><div><p className="eyebrow">02 / ASSESSMENT</p><h2>{change?.oldComponentId} → {change?.proposedComponentId}</h2><p className="muted">{change?.changeReference} · {assessment.approvalStatus}</p></div><span className="status">{assessment.summaryCounts.totalFindings} findings</span></div><div className="metrics">{Object.entries(assessment.summaryCounts.byClassification).map(([name,count]) => <div key={name}><span>{name}</span><strong>{count}</strong></div>)}<div><span>EVIDENCE GAPS</span><strong>{assessment.summaryCounts.evidenceGapCount}</strong></div></div>{assessment.warnings.length > 0 && <details><summary>{assessment.warnings.length} assessment warnings</summary><ul>{assessment.warnings.map(w => <li key={w}>{w}</li>)}</ul></details>}</section>
      <section className="panel"><div className="section-head"><div><p className="eyebrow">03 / IMPACT EXPLORER</p><h2>Downstream dependencies</h2></div><span className="muted">Select a finding to inspect its path</span></div>{assessment.findings.length === 0 ? <p>No downstream dependencies were found.</p> : <div className="explorer"><div className="findings">{assessment.findings.map(f => <button className={'finding ' + (chosen?.nodeId === f.nodeId ? 'active' : '')} key={f.id} onClick={() => setSelected(f.nodeId)}><span><strong>{f.node.code}</strong><small>{f.node.name}</small></span><span><b className={'status '+f.classification.toLowerCase()}>{f.classification}</b><small>{f.node.type.replaceAll('_',' ')}</small></span></button>)}</div>{chosen && <article className="detail"><p className="eyebrow">PATH INSPECTION</p><h3>{chosen.node.name}</h3><p><span className={'status '+chosen.classification.toLowerCase()}>{chosen.classification}</span> <span className="status">{chosen.evidenceStatusSummary}</span></p><ol>{chosen.relationshipPath.map((node,i) => <li key={i}>{node}</li>)}</ol><p>{chosen.alternatePathCount} alternate path(s) · {chosen.depth} hop(s)</p><p>{chosen.rationale}</p><h4>Supporting evidence</h4>{chosen.evidenceIds.map(id => { const ev = assessment.evidence.find(e => e.id === id); return <div className="evidence" key={id}><strong>{id} · {ev?.status ?? 'UNRESOLVED'}</strong>{ev ? <><p>{ev.title} — {ev.summary}</p><small>{ev.sourceReference} · revision {ev.revision} · reviewed {ev.reviewDate ?? 'not available'}</small></> : <p>Record not returned by the assessment.</p>}</div>; })}</article>}</div>}</section>
      <section className="panel"><p className="eyebrow">04 / REMEDIATION</p><h2>Engineering review</h2><p className="muted">Proposals require an explicit human decision before Jira creation.</p>{!proposal ? <button disabled={busy || !form.projectKey} onClick={() => void action(async () => setProposal(unwrap(await partscopeApi.proposeRemediation({ changeId: assessment.changeId, targetProjectKey: form.projectKey! })).proposal))}>Generate proposals</button> : <><p>Proposal status: <strong>{proposal.status}</strong></p>{proposal.tasks.map(t => <article className="task" key={t.id}><strong>{t.title}</strong><p>{t.description}</p><small>{t.classification} · {t.approvalState} · Evidence: {t.linkedEvidenceIds.join(', ') || 'none'}</small>{t.jiraIssueKey && <p>Jira: {t.jiraIssueUrl ? <a href={t.jiraIssueUrl} target="_blank" rel="noreferrer">{t.jiraIssueKey}</a> : t.jiraIssueKey}</p>}{t.lastError && <p role="alert">{t.lastError}</p>}</article>)}{(proposal.status === 'PENDING_APPROVAL' || proposal.status === 'APPROVED') && <div className="actions"><button disabled={busy} onClick={() => void action(async () => setProposal(unwrap(await partscopeApi.recordRemediationDecision({ changeId: assessment.changeId, proposalId: proposal.id, decision: 'APPROVE' })).proposal))}>Approve all tasks</button><button className="secondary" disabled={busy} onClick={() => void action(async () => setProposal(unwrap(await partscopeApi.recordRemediationDecision({ changeId: assessment.changeId, proposalId: proposal.id, decision: 'REJECT' })).proposal))}>Reject proposal</button></div>}{['APPROVED','PARTIALLY_CREATED','FAILED'].includes(proposal.status) && <button disabled={busy} onClick={() => void action(async () => { const result = unwrap(await partscopeApi.createRemediation({ changeId: assessment.changeId, proposalId: proposal.id })); setProposal(result.proposal); if (result.failedTasks.length) setError(result.failedTasks.map(t => t.message).join(' ')); })}>Create approved Jira tasks</button>}</>}</section>
      <section className="panel"><p className="eyebrow">05 / INVESTIGATE</p><h2>Ask the Rovo agent</h2><p>Use the PARTSCOPE Change Analyst in Jira to investigate this assessment. Rovo availability depends on site configuration.</p><p className="muted">Change ID: {assessment.changeId}</p></section>
    </>}
  </main>;
}
export default App;
