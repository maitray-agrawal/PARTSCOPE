import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ApiError,
  CreateRemediationResponse,
  RovoContextInvestigation,
  RovoRemediationSummary,
} from '../../../shared/api';
import type {
  Assessment,
  EngineeringChange,
  RemediationProposal,
  RemediationTask,
} from '../../../shared/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { StateBlock } from '../components/StateBlock';
import { StatusBadge } from '../components/StatusBadge';
import {
  checkRovoEnabled,
  getHostProjectKey,
  openPartscopeRovoChat,
  type PartscopeService,
} from '../services';
import {
  isSafeJiraUrl,
  summarizeRemediationProposal,
} from '../utils/assessmentSelectors';

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,19}$/;

type DialogAction =
  | { kind: 'APPROVE_SELECTED'; taskIds: string[] }
  | { kind: 'APPROVE_ALL' }
  | { kind: 'REJECT' }
  | { kind: 'CREATE_JIRA'; taskIds: string[]; omitTaskIds: boolean };

export interface DecisionRoomProps {
  service: PartscopeService;
  change: EngineeringChange | null;
  assessment?: Assessment | null;
  initialProposal?: RemediationProposal | null;
  onAssessmentLoaded?: (changeId: string, assessment: Assessment) => void;
  onRemediationUpdated?: (
    change: EngineeringChange,
    assessment?: Assessment
  ) => void;
  onBackToImpact?: () => void;
  rovoChecker?: () => Promise<boolean>;
  rovoOpener?: (prompt: string) => Promise<boolean>;
  hostProjectKeyResolver?: () => Promise<string | null>;
}

export function buildRovoInvestigationPrompt(change: EngineeringChange): string {
  return [
    `Investigate PARTSCOPE engineering change "${change.id}" (${change.changeReference}: ${change.oldComponentId} -> ${change.proposedComponentId}).`,
    'Use only read-only PARTSCOPE actions (get-assessment-context, get-evidence-details, get-remediation-summary).',
    'Summarize affected vehicle variants, components, engineering specifications, validation procedures, quality investigations, CONFIRMED/POTENTIAL/UNKNOWN labels, and evidence gaps.',
    'Never approve substitutions, certify safety, invent evidence, or create Jira issues.',
  ].join(' ');
}

function createStableIdempotencyKey(proposalId: string, signature: string): string {
  const randomSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  const cleanedProp = proposalId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40);
  const sigHash = signature.length;
  return `ps-${cleanedProp}-${sigHash}-${randomSuffix}`;
}

function hydrateProposalFromSummary(
  changeId: string,
  assessmentId: string,
  summary: RovoRemediationSummary,
  fallbackProjectKey = ''
): RemediationProposal {
  const normalizedProjectKey = (
    summary.targetProjectKey ??
    fallbackProjectKey ??
    ''
  )
    .trim()
    .toUpperCase();
  const tasks: RemediationTask[] = summary.tasks.map((t) => ({
    id: t.id,
    proposalId: summary.proposalId,
    title: t.title,
    description: 'Persisted remediation task retrieved from backend summary.',
    issueType: 'Task',
    priority: 'Medium',
    targetProjectKey: normalizedProjectKey,
    linkedFindingIds: [],
    linkedEvidenceIds: [],
    classification: t.classification as RemediationTask['classification'],
    approvalState: t.approvalState as RemediationTask['approvalState'],
    jiraIssueKey: t.jiraIssueKey,
    jiraIssueUrl: t.jiraIssueUrl ?? null,
    lastError: null,
  }));

  return {
    id: summary.proposalId,
    changeId,
    assessmentId,
    ...(normalizedProjectKey ? { targetProjectKey: normalizedProjectKey } : {}),
    createdAt: '',
    updatedAt: '',
    status: summary.status as RemediationProposal['status'],
    approvedBy: summary.approvalRequired ? null : 'server-recorded',
    approvedAt: null,
    rejectedBy: summary.status === 'REJECTED' ? 'server-recorded' : null,
    rejectedAt: null,
    rejectionReason: null,
    tasks,
  };
}

/**
 * Decision Room screen: integrates read-only Rovo investigation launch,
 * remediation proposal review, explicit human approval/rejection via ConfirmDialog,
 * and separate explicit Jira issue creation with idempotent retry support.
 */
export function DecisionRoom({
  service,
  change,
  assessment: propAssessment,
  initialProposal = null,
  onAssessmentLoaded,
  onRemediationUpdated,
  onBackToImpact,
  rovoChecker = checkRovoEnabled,
  rovoOpener = openPartscopeRovoChat,
  hostProjectKeyResolver = getHostProjectKey,
}: DecisionRoomProps) {
  const [assessment, setAssessment] = useState<Assessment | null>(
    propAssessment ?? null
  );
  const [loadingContext, setLoadingContext] = useState<boolean>(
    Boolean(change) && propAssessment === undefined
  );
  const [contextError, setContextError] = useState<ApiError | null>(null);

  const [targetProjectKey, setTargetProjectKey] = useState<string>(
    change?.projectKey?.trim().toUpperCase() || ''
  );
  const [projectKeyError, setProjectKeyError] = useState<string | null>(null);
  const [updatingProjectKey, setUpdatingProjectKey] = useState<boolean>(false);
  const projectKeyEditedRef = useRef<boolean>(false);

  const [proposal, setProposal] = useState<RemediationProposal | null>(
    initialProposal
  );
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>(() =>
    initialProposal
      ? initialProposal.tasks
          .filter(
            (t) =>
              t.approvalState === 'PROPOSED' || t.approvalState === 'APPROVED'
          )
          .map((t) => t.id)
      : []
  );

  const [proposing, setProposing] = useState<boolean>(false);
  const [submittingDecision, setSubmittingDecision] = useState<boolean>(false);
  const [creatingJira, setCreatingJira] = useState<boolean>(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [lastCreationResult, setLastCreationResult] =
    useState<CreateRemediationResponse | null>(null);

  const [dialogAction, setDialogAction] = useState<DialogAction | null>(null);
  const [rejectionReason, setRejectionReason] = useState<string>('');

  const [rovoAvailability, setRovoAvailability] = useState<
    'checking' | 'available' | 'unavailable'
  >('checking');
  const [launchingRovo, setLaunchingRovo] = useState<boolean>(false);
  const [rovoNotice, setRovoNotice] = useState<string | null>(null);
  const [rovoError, setRovoError] = useState<ApiError | null>(null);
  const [rovoPreview, setRovoPreview] =
    useState<RovoContextInvestigation | null>(null);
  const [loadingRovoPreview, setLoadingRovoPreview] = useState<boolean>(false);

  const mountedRef = useRef<boolean>(true);
  const reqSeqRef = useRef<number>(0);
  const idempotencyKeysRef = useRef<Record<string, string>>({});
  const proposalRef = useRef<RemediationProposal | null>(initialProposal);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const syncProposalSelection = useCallback((nextProposal: RemediationProposal) => {
    proposalRef.current = nextProposal;
    setProposal(nextProposal);
    const proposalKey = (
      nextProposal.targetProjectKey ??
      nextProposal.tasks[0]?.targetProjectKey ??
      ''
    )
      .trim()
      .toUpperCase();
    if (proposalKey) {
      setTargetProjectKey(proposalKey);
    }
    const selectable = nextProposal.tasks
      .filter(
        (t) => t.approvalState === 'PROPOSED' || t.approvalState === 'APPROVED'
      )
      .map((t) => t.id);
    setSelectedTaskIds(selectable);
  }, []);

  // Probe live Rovo bridge availability when component mounts or active change switches
  useEffect(() => {
    if (!change) {
      setRovoAvailability('unavailable');
      return;
    }
    let cancelled = false;
    setRovoAvailability('checking');
    setRovoNotice(null);
    setRovoError(null);

    void (async () => {
      try {
        const enabled = await rovoChecker();
        if (!cancelled && mountedRef.current) {
          setRovoAvailability(enabled ? 'available' : 'unavailable');
        }
      } catch {
        if (!cancelled && mountedRef.current) {
          setRovoAvailability('unavailable');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [change, rovoChecker]);

  const hydratedFallbackProjectKey =
    change?.projectKey?.trim().toUpperCase() || '';

  useEffect(() => {
    const initialKey = change?.projectKey?.trim().toUpperCase() || '';
    projectKeyEditedRef.current = false;
    setTargetProjectKey(initialKey);
    setProjectKeyError(null);
    setActionError(null);
    setLastCreationResult(null);
    setRovoPreview(null);
    if (!change || proposalRef.current?.changeId !== change.id) {
      proposalRef.current = initialProposal;
      setProposal(initialProposal);
    }

    if (!change || initialKey || initialProposal) {
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const hostKey = await hostProjectKeyResolver();
        if (
          !cancelled &&
          mountedRef.current &&
          hostKey &&
          !projectKeyEditedRef.current
        ) {
          setTargetProjectKey((prev) => prev || hostKey);
        }
      } catch {
        // Global page or outside-Jira environments require explicit target project input
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [change, hostProjectKeyResolver, initialProposal]);

  // Load assessment & hydrate existing persisted proposal summary when needed
  useEffect(() => {
    if (!change) {
      setAssessment(null);
      setContextError(null);
      setLoadingContext(false);
      return;
    }

    const requestSeq = ++reqSeqRef.current;
    const changeId = change.id;

    if (propAssessment !== undefined) {
      setAssessment(propAssessment);
      setLoadingContext(false);
      if (
        propAssessment &&
        !initialProposal &&
        propAssessment.approvalStatus !== 'PENDING' &&
        proposalRef.current?.changeId !== changeId
      ) {
        void service
          .investigateWithRovo({ changeId })
          .then((res) => {
            if (!mountedRef.current || reqSeqRef.current !== requestSeq) return;
            if (res.ok && res.data?.remediationSummary) {
              syncProposalSelection(
                hydrateProposalFromSummary(
                  changeId,
                  propAssessment.id,
                  res.data.remediationSummary,
                  hydratedFallbackProjectKey
                )
              );
            }
          })
          .catch(() => {
            // Read-only hydration fallback is best-effort
          });
      }
      return;
    }

    setLoadingContext(true);
    setContextError(null);

    void (async () => {
      try {
        const asmRes = await service.getAssessment({ changeId });
        if (!mountedRef.current || reqSeqRef.current !== requestSeq) return;

        if (!asmRes.ok || !asmRes.data) {
          setAssessment(null);
          setContextError(
            asmRes.error ?? {
              code: 'INTERNAL_ERROR',
              message: 'Unable to retrieve assessment for Decision Room.',
            }
          );
          return;
        }

        const loadedAsm = asmRes.data.assessment;
        setAssessment(loadedAsm);
        onAssessmentLoaded?.(changeId, loadedAsm);

        if (
          !initialProposal &&
          loadedAsm.approvalStatus !== 'PENDING' &&
          proposalRef.current?.changeId !== changeId
        ) {
          const rovoRes = await service.investigateWithRovo({ changeId });
          if (!mountedRef.current || reqSeqRef.current !== requestSeq) return;
          if (rovoRes.ok && rovoRes.data?.remediationSummary) {
            syncProposalSelection(
              hydrateProposalFromSummary(
                changeId,
                loadedAsm.id,
                rovoRes.data.remediationSummary,
                hydratedFallbackProjectKey
              )
            );
          }
        }
      } catch (err: unknown) {
        if (!mountedRef.current || reqSeqRef.current !== requestSeq) return;
        setContextError({
          code: 'INTERNAL_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Unexpected error loading Decision Room context.',
        });
      } finally {
        if (mountedRef.current && reqSeqRef.current === requestSeq) {
          setLoadingContext(false);
        }
      }
    })();
  }, [
    change,
    hydratedFallbackProjectKey,
    initialProposal,
    onAssessmentLoaded,
    propAssessment,
    service,
    syncProposalSelection,
  ]);

  const approvableTasks = useMemo(() => {
    if (!proposal) return [];
    if (proposal.status !== 'PENDING_APPROVAL' && proposal.status !== 'APPROVED') {
      return [];
    }
    return proposal.tasks.filter((t) => t.approvalState !== 'CREATED');
  }, [proposal]);

  const retryableApprovedTasks = useMemo(() => {
    if (!proposal) return [];
    if (
      proposal.status !== 'APPROVED' &&
      proposal.status !== 'PARTIALLY_CREATED' &&
      proposal.status !== 'FAILED'
    ) {
      return [];
    }
    return proposal.tasks.filter(
      (t) => t.approvalState === 'APPROVED' || t.approvalState === 'FAILED'
    );
  }, [proposal]);

  const selectedValidTaskIds = useMemo(() => {
    const allowed = new Set(approvableTasks.map((t) => t.id));
    return selectedTaskIds.filter((id) => allowed.has(id));
  }, [approvableTasks, selectedTaskIds]);

  const handleLaunchRovo = async () => {
    if (!change || launchingRovo) return;
    setLaunchingRovo(true);
    setRovoError(null);
    setRovoNotice(null);
    const prompt = buildRovoInvestigationPrompt(change);

    try {
      const opened = await rovoOpener(prompt);
      if (!mountedRef.current) return;
      if (!opened) {
        setRovoError({
          code: 'ROVO_UNAVAILABLE',
          message:
            'Could not open Rovo agent "PARTSCOPE Change Analyst". Confirm Rovo is enabled on this Jira site.',
        });
        return;
      }
      setRovoNotice(
        `Opened Rovo chat with PARTSCOPE Change Analyst (partscope-change-analyst) for read-only investigation of ${change.id}. Check the Jira sidebar for the agent response.`
      );
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setRovoError({
        code: 'ROVO_UNAVAILABLE',
        message:
          err instanceof Error ? err.message : 'Failed to launch Rovo sidebar.',
      });
    } finally {
      if (mountedRef.current) {
        setLaunchingRovo(false);
      }
    }
  };

  const handleLoadRovoPreview = async () => {
    if (!change || loadingRovoPreview) return;
    setLoadingRovoPreview(true);
    setRovoError(null);

    try {
      const res = await service.investigateWithRovo({ changeId: change.id });
      if (!mountedRef.current) return;
      if (!res.ok || !res.data) {
        setRovoError(
          res.error ?? {
            code: 'ROVO_UNAVAILABLE',
            message: 'Unable to retrieve read-only Rovo context.',
          }
        );
        return;
      }
      setRovoPreview(res.data);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setRovoError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error loading Rovo context preview.',
      });
    } finally {
      if (mountedRef.current) {
        setLoadingRovoPreview(false);
      }
    }
  };

  const handleProposeRemediation = async () => {
    if (!change || proposing) return;
    const normalizedKey = targetProjectKey.trim().toUpperCase();
    if (!normalizedKey) {
      setProjectKeyError(
        'Enter an existing Jira project key from your site (e.g. ENG, KAN) before proposing remediation tasks.'
      );
      return;
    }
    if (!PROJECT_KEY_PATTERN.test(normalizedKey)) {
      setProjectKeyError(
        'Enter a valid uppercase Jira project key (1–20 letters, digits, or underscores starting with A–Z).'
      );
      return;
    }

    setProjectKeyError(null);
    setActionError(null);
    setLastCreationResult(null);
    setProposing(true);

    try {
      const res = await service.proposeRemediation({
        changeId: change.id,
        targetProjectKey: normalizedKey,
      });
      if (!mountedRef.current) return;

      if (!res.ok || !res.data) {
        setActionError(
          res.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Failed to generate remediation proposal.',
          }
        );
        return;
      }

      syncProposalSelection(res.data.proposal);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setActionError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error generating proposal.',
      });
    } finally {
      if (mountedRef.current) {
        setProposing(false);
      }
    }
  };

  const handleUpdateProposalProject = async () => {
    if (!change || !proposal || updatingProjectKey || creatingJira) return;
    const normalizedKey = targetProjectKey.trim().toUpperCase();
    if (!normalizedKey) {
      setProjectKeyError('Enter an existing Jira project key (e.g. ENG, KAN).');
      return;
    }
    if (!PROJECT_KEY_PATTERN.test(normalizedKey)) {
      setProjectKeyError(
        'Enter a valid uppercase Jira project key (1–20 letters, digits, or underscores starting with A–Z).'
      );
      return;
    }

    setProjectKeyError(null);
    setActionError(null);
    setLastCreationResult(null);
    setUpdatingProjectKey(true);

    try {
      const res = await service.updateProposalProject({
        changeId: change.id,
        proposalId: proposal.id,
        targetProjectKey: normalizedKey,
      });
      if (!mountedRef.current) return;

      if (!res.ok || !res.data) {
        setActionError(
          res.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Failed to update target Jira project key.',
          }
        );
        return;
      }

      syncProposalSelection(res.data.proposal);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setActionError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error updating target Jira project key.',
      });
    } finally {
      if (mountedRef.current) {
        setUpdatingProjectKey(false);
      }
    }
  };

  const handleConfirmDialogAction = async () => {
    if (!change || !proposal || !dialogAction) return;
    if (submittingDecision || creatingJira) return;

    setActionError(null);

    if (
      dialogAction.kind === 'APPROVE_SELECTED' ||
      dialogAction.kind === 'APPROVE_ALL' ||
      dialogAction.kind === 'REJECT'
    ) {
      setSubmittingDecision(true);
      try {
        const res = await service.recordRemediationDecision(
          dialogAction.kind === 'REJECT'
            ? {
                changeId: change.id,
                proposalId: proposal.id,
                decision: 'REJECT',
                rejectionReason: rejectionReason.trim() || undefined,
              }
            : dialogAction.kind === 'APPROVE_SELECTED'
              ? {
                  changeId: change.id,
                  proposalId: proposal.id,
                  decision: 'APPROVE',
                  approvedTaskIds: dialogAction.taskIds,
                }
              : {
                  changeId: change.id,
                  proposalId: proposal.id,
                  decision: 'APPROVE',
                }
        );

        if (!mountedRef.current) return;
        if (!res.ok || !res.data) {
          setActionError(
            res.error ?? {
              code: 'INTERNAL_ERROR',
              message: 'Failed to record remediation decision.',
            }
          );
          setDialogAction(null);
          return;
        }

        syncProposalSelection(res.data.proposal);
        setDialogAction(null);
        setRejectionReason('');
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        setActionError({
          code: 'INTERNAL_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Unexpected error recording decision.',
        });
        setDialogAction(null);
      } finally {
        if (mountedRef.current) {
          setSubmittingDecision(false);
        }
      }
      return;
    }

    // Explicit Jira creation after separate human confirmation
    setCreatingJira(true);
    try {
      const signature = dialogAction.omitTaskIds
        ? 'ALL_APPROVED'
        : [...dialogAction.taskIds].sort().join(',');
      const cacheKey = `${proposal.id}:${signature}`;
      if (!idempotencyKeysRef.current[cacheKey]) {
        idempotencyKeysRef.current[cacheKey] = createStableIdempotencyKey(
          proposal.id,
          signature
        );
      }
      const idempotencyKey = idempotencyKeysRef.current[cacheKey];

      const res = await service.createRemediation({
        changeId: change.id,
        proposalId: proposal.id,
        ...(dialogAction.omitTaskIds ? {} : { taskIds: dialogAction.taskIds }),
        idempotencyKey,
      });

      if (!mountedRef.current) return;
      if (!res.ok || !res.data) {
        setActionError(
          res.error ?? {
            code: 'JIRA_API_ERROR',
            message: 'Jira remediation issue creation failed.',
          }
        );
        setDialogAction(null);
        return;
      }

      syncProposalSelection(res.data.proposal);
      setLastCreationResult(res.data);
      setDialogAction(null);

      // Refresh assessment and change state cache cleanly in parent if provided
      const [refreshedChange, refreshedAsm] = await Promise.all([
        service.getChange({ changeId: change.id }),
        service.getAssessment({ changeId: change.id }),
      ]);
      if (!mountedRef.current) return;
      const nextAsm =
        refreshedAsm.ok && refreshedAsm.data ? refreshedAsm.data.assessment : undefined;
      if (nextAsm) {
        setAssessment(nextAsm);
      }
      if (refreshedChange.ok && refreshedChange.data) {
        onRemediationUpdated?.(refreshedChange.data.change, nextAsm);
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setActionError({
        code: 'JIRA_API_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error creating Jira remediation tasks.',
      });
      setDialogAction(null);
    } finally {
      if (mountedRef.current) {
        setCreatingJira(false);
      }
    }
  };

  if (!change) {
    return (
      <section aria-label="Decision Room">
        <StateBlock
          kind="empty"
          title="No engineering change selected"
          message="Select a registered and analyzed engineering change in Engineering Cockpit to review remediation proposals."
        />
      </section>
    );
  }

  if (loadingContext) {
    return (
      <section aria-label="Decision Room">
        <StateBlock
          kind="loading"
          title="Loading Decision Room…"
          message={`Retrieving persisted assessment and remediation status for ${change.changeReference}.`}
        />
      </section>
    );
  }

  if (contextError) {
    if (contextError.code === 'NOT_FOUND') {
      return (
        <section aria-label="Decision Room">
          <StateBlock
            kind="empty"
            title="Run impact analysis first"
            message={`Change ${change.changeReference} does not have a persisted assessment yet. Run impact analysis before proposing remediation tasks.`}
            actionLabel={onBackToImpact ? 'Open Impact Explorer' : undefined}
            onAction={onBackToImpact}
          />
        </section>
      );
    }
    return (
      <section aria-label="Decision Room">
        <StateBlock kind="error" error={contextError} />
      </section>
    );
  }

  if (!assessment) {
    return (
      <section aria-label="Decision Room">
        <StateBlock
          kind="empty"
          title="No impact assessment available"
          message="Complete impact analysis before opening remediation proposals."
          actionLabel={onBackToImpact ? 'Open Impact Explorer' : undefined}
          onAction={onBackToImpact}
        />
      </section>
    );
  }

  const counts = summarizeRemediationProposal(proposal);
  const proposalTargetProjectKey = (
    proposal?.targetProjectKey ??
    proposal?.tasks[0]?.targetProjectKey ??
    ''
  )
    .trim()
    .toUpperCase();
  const hasAnyCreatedTask = Boolean(
    proposal &&
      (proposal.status === 'CREATED' ||
        proposal.status === 'PARTIALLY_CREATED' ||
        proposal.tasks.some(
          (t) => t.approvalState === 'CREATED' || Boolean(t.jiraIssueKey)
        ))
  );
  const canEditProposalProject =
    proposal !== null && !hasAnyCreatedTask && proposal.status !== 'REJECTED';
  const canApproveOrReject =
    proposal !== null &&
    (proposal.status === 'PENDING_APPROVAL' || proposal.status === 'APPROVED');
  const canCreateJira =
    proposal !== null &&
    (proposal.status === 'APPROVED' ||
      proposal.status === 'PARTIALLY_CREATED' ||
      (proposal.status === 'FAILED' && Boolean(proposal.approvedBy))) &&
    retryableApprovedTasks.length > 0;

  return (
    <section aria-label="Decision Room">
      <div className="ps-section-header">
        <div>
          <h2 className="ps-section-header__title">
            Decision Room — {change.changeReference}
          </h2>
          <p className="ps-section-header__desc">
            <span className="ps-mono">{change.oldComponentId}</span> →{' '}
            <span className="ps-mono">{change.proposedComponentId}</span> ·
            Human-gated remediation approval and read-only Rovo investigation.
          </p>
        </div>
        {onBackToImpact && (
          <button type="button" className="ps-btn" onClick={onBackToImpact}>
            Back to Impact Explorer
          </button>
        )}
      </div>

      {/* Section 1: Read-only Rovo Investigation Panel */}
      <article className="ps-card" style={{ marginBottom: '16px' }}>
        <div className="ps-section-header">
          <div>
            <h3 className="ps-section-header__title" style={{ fontSize: '15px' }}>
              Rovo Investigation — PARTSCOPE Change Analyst
            </h3>
            <p className="ps-section-header__desc">
              Read-only AI assistant over persisted engineering findings and evidence records. Live site availability depends on your Jira workspace Rovo access.
            </p>
          </div>
          <div className="ps-row-actions">
            <span
              className={`ps-badge ${
                rovoAvailability === 'available'
                  ? 'ps-badge--confirmed'
                  : 'ps-badge--unknown'
              }`}
            >
              Rovo:{' '}
              {rovoAvailability === 'checking'
                ? 'Checking…'
                : rovoAvailability === 'available'
                  ? 'Available'
                  : 'Unavailable in current context'}
            </span>
            <span className="ps-badge ps-badge--neutral">
              READ-ONLY ASSISTANT · NO WRITES
            </span>
          </div>
        </div>

        <div className="ps-row-actions">
          <button
            type="button"
            className="ps-btn ps-btn-primary"
            disabled={launchingRovo || rovoAvailability === 'checking'}
            onClick={() => void handleLaunchRovo()}
          >
            {launchingRovo ? 'Launching Rovo…' : 'Investigate with Rovo'}
          </button>
          <button
            type="button"
            className="ps-btn"
            disabled={loadingRovoPreview}
            onClick={() => void handleLoadRovoPreview()}
          >
            {loadingRovoPreview ? 'Loading context…' : 'Preview Rovo Context'}
          </button>
        </div>

        {rovoAvailability === 'unavailable' && !rovoNotice && (
          <p className="ps-field__hint" style={{ marginTop: '10px' }} role="status">
            Rovo is not enabled or available in this Jira context. Click{' '}
            <strong>Preview Rovo Context</strong> above to inspect the exact read-only summary the agent receives.
          </p>
        )}
        {rovoNotice && (
          <div className="ps-alert-banner" role="status" style={{ marginTop: '12px' }}>
            {rovoNotice}
          </div>
        )}
        {rovoError && (
          <div style={{ marginTop: '12px' }}>
            <StateBlock kind="error" error={rovoError} />
          </div>
        )}
        {rovoPreview && (
          <div className="ps-alert-banner" role="region" aria-label="Read-only Rovo context preview" style={{ marginTop: '12px', flexDirection: 'column', alignItems: 'flex-start' }}>
            <strong>Read-only Rovo Context Preview (Rovo availability is checked by the Jira runtime)</strong>
            <span>{rovoPreview.summary}</span>
            <span className="ps-field__hint">
              Previewing context reads persisted backend assessment records only; it does not verify tenant Rovo entitlement or prove successful agent invocation.
            </span>
            <span className="ps-field__hint">
              Variants: {rovoPreview.affectedVehicleVariants.length} · Components: {rovoPreview.affectedComponents.length} · Specs/Validation: {rovoPreview.relevantProceduresAndSpecs.length} · Quality Investigations: {rovoPreview.qualityInvestigations.length} · Evidence gaps: {rovoPreview.evidenceGaps.length}
            </span>
          </div>
        )}
      </article>

      {/* Section 2: Proposal Generation or Active Proposal */}
      <article className="ps-card">
        <div className="ps-section-header">
          <div>
            <h3 className="ps-section-header__title" style={{ fontSize: '15px' }}>
              Human-Gated Remediation Proposal &amp; Jira Tasks
            </h3>
            <p className="ps-section-header__desc">
              Proposal generation prepares review tasks only. Jira issue creation requires explicit human approval and separate confirmation.
            </p>
          </div>
          {proposal && (
            <StatusBadge status={proposal.status} prefix="Proposal status" />
          )}
        </div>

        {actionError && (
          <div style={{ marginBottom: '14px' }}>
            <StateBlock kind="error" error={actionError} />
          </div>
        )}

        {lastCreationResult && (
          <div className="ps-alert-banner" role="status" style={{ marginBottom: '14px', flexDirection: 'column', alignItems: 'flex-start' }}>
            <strong>Jira Remediation Execution Result</strong>
            <span>
              Newly created: {lastCreationResult.createdIssueKeys.length > 0 ? lastCreationResult.createdIssueKeys.join(', ') : 'None'} · Already created/recovered: {lastCreationResult.alreadyCreatedIssueKeys.length > 0 ? lastCreationResult.alreadyCreatedIssueKeys.join(', ') : 'None'} · Failed: {lastCreationResult.failedTasks.length}
            </span>
            {lastCreationResult.failedTasks.length > 0 && (
              <ul className="ps-alert-banner__list">
                {lastCreationResult.failedTasks.map((failure) => (
                  <li key={failure.taskId}>
                    <span className="ps-mono">{failure.taskId}</span> [{failure.code}]: {failure.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {!proposal && (
          <div className="ps-form">
            <div className="ps-field" style={{ maxWidth: '360px' }}>
              <label className="ps-field__label" htmlFor="dr-project-key">
                Target Jira project key *
              </label>
              <input
                id="dr-project-key"
                type="text"
                className="ps-input ps-mono"
                value={targetProjectKey}
                onChange={(e) => {
                  projectKeyEditedRef.current = true;
                  setTargetProjectKey(e.target.value.toUpperCase());
                  setProjectKeyError(null);
                }}
                aria-invalid={Boolean(projectKeyError)}
                aria-describedby={
                  projectKeyError ? 'dr-project-key-error dr-project-key-hint' : 'dr-project-key-hint'
                }
                placeholder="e.g. ENG, KAN"
              />
              <span id="dr-project-key-hint" className="ps-field__hint">
                Enter an existing Jira project key on your site where you hold Create Issues permission.
              </span>
              {projectKeyError && (
                <p id="dr-project-key-error" className="ps-field__error" role="alert">
                  {projectKeyError}
                </p>
              )}
            </div>
            <div className="ps-row-actions">
              <button
                type="button"
                className="ps-btn ps-btn-primary"
                disabled={proposing}
                onClick={() => void handleProposeRemediation()}
              >
                {proposing ? 'Verifying project & proposing…' : 'Propose Remediation Tasks'}
              </button>
            </div>
          </div>
        )}

        {proposal && (
          <>
            <div className="ps-kpi-grid" role="region" aria-label="Proposal summary">
              <div className="ps-kpi-card">
                <span className="ps-kpi-card__label">Proposal ID</span>
                <span className="ps-mono" style={{ fontSize: '13px', fontWeight: 700 }}>
                  {proposal.id}
                </span>
                <span className="ps-kpi-card__sub">
                  Selected for approval: {selectedValidTaskIds.length} / {approvableTasks.length}
                </span>
              </div>
              <div className="ps-kpi-card">
                <span className="ps-kpi-card__label">Target Jira Project</span>
                <span className="ps-mono" style={{ fontSize: '16px', fontWeight: 700 }}>
                  {proposalTargetProjectKey || 'Not set'}
                </span>
                <span className="ps-kpi-card__sub">
                  {hasAnyCreatedTask
                    ? 'Locked after Jira issue creation'
                    : proposal.status === 'REJECTED'
                      ? 'Locked (proposal rejected)'
                      : 'Editable before Jira creation'}
                </span>
              </div>
              <div className="ps-kpi-card">
                <span className="ps-kpi-card__label">Total Tasks</span>
                <span className="ps-kpi-card__value">{counts.totalTasks}</span>
                <span className="ps-kpi-card__sub">
                  {counts.proposed} proposed · {counts.approved} approved
                </span>
              </div>
              <div className="ps-kpi-card">
                <span className="ps-kpi-card__label">Jira Issues Created</span>
                <span className="ps-kpi-card__value">{counts.created}</span>
                <span className="ps-kpi-card__sub">
                  {counts.failed} failed · {counts.rejected} rejected
                </span>
              </div>
            </div>

            {canEditProposalProject && (
              <div className="ps-row-actions" style={{ marginBottom: '12px', alignItems: 'flex-end' }}>
                <div className="ps-field" style={{ maxWidth: '280px', marginBottom: 0 }}>
                  <label className="ps-field__label" htmlFor="dr-edit-project-key">
                    Change target Jira project key
                  </label>
                  <input
                    id="dr-edit-project-key"
                    type="text"
                    className="ps-input ps-mono"
                    value={targetProjectKey}
                    disabled={updatingProjectKey || creatingJira || submittingDecision}
                    onChange={(e) => {
                      projectKeyEditedRef.current = true;
                      setTargetProjectKey(e.target.value.toUpperCase());
                      setProjectKeyError(null);
                    }}
                    aria-invalid={Boolean(projectKeyError)}
                    placeholder="e.g. ENG, KAN"
                  />
                  {projectKeyError && (
                    <p className="ps-field__error" role="alert">
                      {projectKeyError}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="ps-btn"
                  disabled={
                    updatingProjectKey ||
                    creatingJira ||
                    submittingDecision ||
                    targetProjectKey.trim().toUpperCase() === proposalTargetProjectKey
                  }
                  onClick={() => void handleUpdateProposalProject()}
                >
                  {updatingProjectKey ? 'Updating Project…' : 'Update Project Key'}
                </button>
              </div>
            )}

            {canApproveOrReject && (
              <div className="ps-row-actions" style={{ marginBottom: '12px' }}>
                <button
                  type="button"
                  className="ps-btn"
                  onClick={() =>
                    setSelectedTaskIds(approvableTasks.map((t) => t.id))
                  }
                >
                  Select all eligible ({approvableTasks.length})
                </button>
                <button
                  type="button"
                  className="ps-btn"
                  onClick={() => setSelectedTaskIds([])}
                >
                  Deselect all
                </button>
                <button
                  type="button"
                  className="ps-btn ps-btn-primary"
                  disabled={selectedValidTaskIds.length === 0 || submittingDecision}
                  onClick={() =>
                    setDialogAction({
                      kind: 'APPROVE_SELECTED',
                      taskIds: selectedValidTaskIds,
                    })
                  }
                >
                  Approve Selected ({selectedValidTaskIds.length})
                </button>
                <button
                  type="button"
                  className="ps-btn ps-btn-primary"
                  disabled={approvableTasks.length === 0 || submittingDecision}
                  onClick={() => setDialogAction({ kind: 'APPROVE_ALL' })}
                >
                  Approve All Tasks
                </button>
                <button
                  type="button"
                  className="ps-btn ps-btn-danger"
                  disabled={submittingDecision}
                  onClick={() => setDialogAction({ kind: 'REJECT' })}
                >
                  Reject Proposal
                </button>
              </div>
            )}

            {canCreateJira && (
              <div className="ps-row-actions" style={{ marginBottom: '12px' }}>
                <button
                  type="button"
                  className="ps-btn ps-btn-primary"
                  disabled={creatingJira}
                  onClick={() =>
                    setDialogAction({
                      kind: 'CREATE_JIRA',
                      taskIds: retryableApprovedTasks.map((t) => t.id),
                      omitTaskIds: true,
                    })
                  }
                >
                  {creatingJira
                    ? 'Creating Jira Tasks…'
                    : proposal.status === 'PARTIALLY_CREATED' || proposal.status === 'FAILED'
                      ? `Retry Jira Task Creation (${retryableApprovedTasks.length})`
                      : `Create Jira Tasks (${retryableApprovedTasks.length})`}
                </button>
              </div>
            )}

            <div className="ps-table-wrap">
              <table className="ps-table">
                <thead>
                  <tr>
                    <th scope="col">Select</th>
                    <th scope="col">Task &amp; Rationale</th>
                    <th scope="col">Classification</th>
                    <th scope="col">Priority</th>
                    <th scope="col">Approval State</th>
                    <th scope="col">Jira Issue</th>
                  </tr>
                </thead>
                <tbody>
                  {proposal.tasks.map((task) => {
                    const isEligible =
                      canApproveOrReject && task.approvalState !== 'CREATED';
                    const isChecked = selectedValidTaskIds.includes(task.id);

                    return (
                      <tr key={task.id}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select remediation task ${task.title}`}
                            checked={isChecked}
                            disabled={!isEligible}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSelectedTaskIds((prev) =>
                                checked
                                  ? [...new Set([...prev, task.id])]
                                  : prev.filter((id) => id !== task.id)
                              );
                            }}
                          />
                          {!isEligible && (
                            <div className="ps-field__hint">
                              {task.approvalState === 'CREATED'
                                ? 'Already created'
                                : task.approvalState === 'REJECTED'
                                  ? 'Rejected'
                                  : 'Locked'}
                            </div>
                          )}
                        </td>
                        <td>
                          <div>
                            <strong>{task.title}</strong>
                          </div>
                          <div className="ps-field__hint">{task.description}</div>
                          <div className="ps-field__hint ps-mono">
                            Findings: {task.linkedFindingIds.join(', ') || 'None'} · Evidence: {task.linkedEvidenceIds.join(', ') || 'None'}
                          </div>
                          {task.lastError && (
                            <p className="ps-field__error" role="alert">
                              {task.lastError}
                            </p>
                          )}
                        </td>
                        <td>
                          <StatusBadge status={task.classification} />
                        </td>
                        <td>{task.priority}</td>
                        <td>
                          <StatusBadge status={task.approvalState} />
                        </td>
                        <td>
                          {task.jiraIssueKey ? (
                            isSafeJiraUrl(task.jiraIssueUrl) ? (
                              <a
                                href={task.jiraIssueUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="ps-mono"
                              >
                                {task.jiraIssueKey}
                              </a>
                            ) : (
                              <span className="ps-mono">{task.jiraIssueKey}</span>
                            )
                          ) : (
                            <span className="ps-field__hint">Not created</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </article>

      <ConfirmDialog
        open={dialogAction !== null}
        title={
          dialogAction?.kind === 'REJECT'
            ? 'Reject remediation proposal'
            : dialogAction?.kind === 'CREATE_JIRA'
              ? 'Create Jira remediation issues'
              : 'Approve remediation tasks'
        }
        description={
          dialogAction?.kind === 'REJECT'
            ? `Rejecting proposal ${proposal?.id ?? ''} marks uncreated tasks REJECTED and prevents Jira issue creation.`
            : dialogAction?.kind === 'CREATE_JIRA'
              ? `This will invoke PARTSCOPE backend Jira creation for ${dialogAction.taskIds.length} approved task(s) in project ${proposalTargetProjectKey || targetProjectKey}.`
              : dialogAction?.kind === 'APPROVE_SELECTED'
                ? `Approve ${dialogAction.taskIds.length} selected task(s) for ${change.changeReference}. Approving tasks does not create Jira issues yet.`
                : `Approve all tasks in proposal ${proposal?.id ?? ''} for ${change.changeReference}. Approving tasks does not create Jira issues yet.`
        }
        confirmLabel={
          dialogAction?.kind === 'REJECT'
            ? 'Confirm Rejection'
            : dialogAction?.kind === 'CREATE_JIRA'
              ? 'Confirm Jira Issue Creation'
              : 'Confirm Approval'
        }
        tone={dialogAction?.kind === 'REJECT' ? 'danger' : 'primary'}
        busy={submittingDecision || creatingJira}
        onCancel={() => {
          setDialogAction(null);
          setRejectionReason('');
        }}
        onConfirm={() => void handleConfirmDialogAction()}
      >
        {dialogAction?.kind === 'REJECT' && (
          <div className="ps-field">
            <label className="ps-field__label" htmlFor="dr-reject-reason">
              Rejection reason (optional)
            </label>
            <input
              id="dr-reject-reason"
              type="text"
              className="ps-input"
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="Explain why remediation tasks are rejected"
            />
          </div>
        )}
      </ConfirmDialog>
    </section>
  );
}
