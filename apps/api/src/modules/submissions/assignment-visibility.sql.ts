import { Prisma } from "@prisma/client";

/**
 * Student-facing assignment visibility predicate. The caller must bind the
 * cohort-session relation with the fixed alias `cs` before interpolating it.
 */
export const ASSIGNMENT_VISIBLE_TO_STUDENT_SQL = Prisma.sql`
  AND cs.release_policy <> 'locked'
  AND cs.released_at IS NOT NULL
  AND cs.released_at <= now()
`;

/** Fixed aliases `l`, `c`: one curriculum-version gate for staff and student assignment reads. */
export const ASSIGNMENT_CURRICULUM_VERSION_SQL = Prisma.sql`
  AND l.curriculum_version_id = c.curriculum_version_id
`;
