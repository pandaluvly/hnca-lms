import { SetMetadata } from "@nestjs/common";

export const COHORT_SCOPE_KEY = "hnca:cohort-scope";

export type CohortScopeAudience = "staff" | "student";

export interface CohortScopeOptions {
  param: string;
  audience: CohortScopeAudience;
}

/**
 * Marks a route whose actor must be permitted to access the cohort named by
 * the given route parameter. CohortResourceGuard is deliberately a no-op for
 * routes without this marker.
 */
export const CohortScope = (options: CohortScopeOptions) =>
  SetMetadata(COHORT_SCOPE_KEY, options);
