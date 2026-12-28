import { ApiError, getStaffCohortSubmissions, getStaffCohorts } from "./api";
import type { StaffCohort, StaffCohortSubmission } from "./schemas";

export type QueueItem = {
  readonly cohort: StaffCohort;
  readonly submission: StaffCohortSubmission;
};

export type StaffSubmissionQueueData = {
  readonly items: readonly QueueItem[];
  readonly failedCohorts: readonly StaffCohort[];
};

export function sortQueueItems(items: readonly QueueItem[]): QueueItem[] {
  return [...items].sort((a, b) => a.submission.submitted_at.localeCompare(b.submission.submitted_at) || a.submission.id.localeCompare(b.submission.id));
}

export async function getQueueItemsForCohort(cohort: StaffCohort): Promise<QueueItem[]> {
  const submissions = await getStaffCohortSubmissions(cohort.id);
  return submissions.map((submission) => ({ cohort, submission }));
}

export async function getStaffSubmissionQueue(): Promise<StaffSubmissionQueueData> {
  const [cohortsResult] = await Promise.allSettled([getStaffCohorts()]);
  if (cohortsResult.status === "rejected") throw cohortsResult.reason;

  const results = await Promise.allSettled(cohortsResult.value.map(getQueueItemsForCohort));
  for (const result of results) {
    if (result.status === "rejected" && result.reason instanceof ApiError && result.reason.kind === "unauthorized") throw result.reason;
  }

  return {
    items: sortQueueItems(results.flatMap((result) => result.status === "fulfilled" ? result.value : [])),
    failedCohorts: cohortsResult.value.filter((_, index) => results[index]?.status === "rejected"),
  };
}
