import type { RemediationProposal } from '../../shared/types.js';
import type { StorageAdapter } from './StorageAdapter.js';

const PROPOSAL_PREFIX = 'remediation:';
const PROPOSAL_BY_CHANGE_PREFIX = 'remediation-by-change:';
const IDEMPOTENCY_PREFIX = 'remediation-idempotency:';

export interface IdempotencyRecord {
  fingerprint: string;
  issueKeys: string[];
}

export class RemediationRepository {
  constructor(private readonly storage: StorageAdapter) {}

  public async save(proposal: RemediationProposal): Promise<void> {
    await this.storage.set(`${PROPOSAL_PREFIX}${proposal.id}`, proposal);
    await this.storage.set(`${PROPOSAL_BY_CHANGE_PREFIX}${proposal.changeId}`, proposal.id);
  }

  public async findById(proposalId: string): Promise<RemediationProposal | undefined> {
    return this.storage.get<RemediationProposal>(`${PROPOSAL_PREFIX}${proposalId}`);
  }

  public async findLatestByChangeId(
    changeId: string
  ): Promise<RemediationProposal | undefined> {
    const proposalId = await this.storage.get<string>(
      `${PROPOSAL_BY_CHANGE_PREFIX}${changeId}`
    );
    if (!proposalId) return undefined;
    return this.findById(proposalId);
  }

  public async getIdempotencyRecord(
    proposalId: string,
    idempotencyKey: string
  ): Promise<IdempotencyRecord | undefined> {
    return this.storage.get<IdempotencyRecord>(
      `${IDEMPOTENCY_PREFIX}${proposalId}:${idempotencyKey}`
    );
  }

  public async saveIdempotencyRecord(
    proposalId: string,
    idempotencyKey: string,
    record: IdempotencyRecord
  ): Promise<void> {
    await this.storage.set(
      `${IDEMPOTENCY_PREFIX}${proposalId}:${idempotencyKey}`,
      record
    );
  }
}
