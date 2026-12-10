import type { Assessment } from '../../shared/types';
import type { StorageAdapter } from './StorageAdapter';

const ASSESSMENT_PREFIX = 'assessment:';

export class AssessmentRepository {
  constructor(private readonly storage: StorageAdapter) {}

  public async save(assessment: Assessment): Promise<void> {
    await this.storage.set(`${ASSESSMENT_PREFIX}${assessment.changeId}`, assessment);
  }

  public async findByChangeId(changeId: string): Promise<Assessment | undefined> {
    return this.storage.get<Assessment>(`${ASSESSMENT_PREFIX}${changeId}`);
  }
}
