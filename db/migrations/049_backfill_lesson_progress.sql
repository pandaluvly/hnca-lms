BEGIN;

WITH candidates AS (
  SELECT enrollment_id, lesson_id FROM lop_hoc.lesson_progress
  UNION
  SELECT ar.enrollment_id, cs.lesson_id
  FROM lop_hoc.attendance_records ar
  JOIN lop_hoc.cohort_sessions cs ON cs.id = ar.cohort_session_id
  WHERE ar.status IN ('present', 'late')
  UNION
  SELECT s.enrollment_id, a.lesson_id
  FROM lop_hoc.assignment_submissions s
  JOIN lop_hoc.assignments a ON a.id = s.assignment_id
  WHERE s.status <> 'draft'
), scored AS (
  SELECT
    c.enrollment_id,
    c.lesson_id,
    l.completion_policy,
    co.delivery_mode,
    COALESCE(existing.video_percent, 0) AS video_percent,
    l.video_id IS NOT NULL AS has_video,
    EXISTS (SELECT 1 FROM lop_hoc.assignments a WHERE a.lesson_id = l.id) AS has_assignment,
    EXISTS (
      SELECT 1
      FROM lop_hoc.attendance_records ar
      JOIN lop_hoc.cohort_sessions cs ON cs.id = ar.cohort_session_id
      WHERE ar.enrollment_id = c.enrollment_id
        AND cs.cohort_id = e.cohort_id
        AND cs.lesson_id = l.id
        AND ar.status IN ('present', 'late')
    ) AS has_attendance,
    EXISTS (
      SELECT 1
      FROM lop_hoc.assignment_submissions s
      JOIN lop_hoc.assignments a ON a.id = s.assignment_id
      WHERE s.enrollment_id = c.enrollment_id
        AND a.lesson_id = l.id
        AND s.status <> 'draft'
    ) AS has_submission,
    EXISTS (
      SELECT 1
      FROM lop_hoc.assignment_submissions s
      JOIN lop_hoc.assignments a ON a.id = s.assignment_id
      WHERE s.enrollment_id = c.enrollment_id
        AND a.lesson_id = l.id
        AND s.status = 'passed'
    ) AS has_passed_submission
  FROM candidates c
  JOIN lop_hoc.enrollments e ON e.id = c.enrollment_id
  JOIN lop_hoc.cohorts co ON co.id = e.cohort_id
  JOIN lop_hoc.lessons l ON l.id = c.lesson_id
  LEFT JOIN lop_hoc.lesson_progress existing
    ON existing.enrollment_id = c.enrollment_id AND existing.lesson_id = c.lesson_id
), desired AS (
  SELECT
    enrollment_id,
    lesson_id,
    CASE
      WHEN completion_policy = 'video_only' AND (CASE WHEN delivery_mode = 'live' THEN has_attendance ELSE NOT has_video OR video_percent >= 90 END) THEN 'completed'
      WHEN completion_policy = 'video_and_submission'
        AND (CASE WHEN delivery_mode = 'live' THEN has_attendance ELSE NOT has_video OR video_percent >= 90 END)
        AND (NOT has_assignment OR has_submission) THEN 'completed'
      WHEN completion_policy = 'submission_passed' AND has_passed_submission THEN 'completed'
      WHEN delivery_mode = 'live' AND has_attendance THEN 'in_progress'
      WHEN delivery_mode <> 'live' AND has_video AND video_percent > 0 THEN 'in_progress'
      WHEN has_submission OR has_passed_submission THEN 'in_progress'
      ELSE 'not_started'
    END AS status
  FROM scored
)
INSERT INTO lop_hoc.lesson_progress (enrollment_id, lesson_id, status, completed_at)
SELECT enrollment_id, lesson_id, status, CASE WHEN status = 'completed' THEN now() ELSE NULL END
FROM desired
ON CONFLICT (enrollment_id, lesson_id) DO UPDATE
SET status = EXCLUDED.status,
    completed_at = CASE WHEN EXCLUDED.status = 'completed' THEN now() ELSE NULL END
WHERE lop_hoc.lesson_progress.status <> 'completed';

COMMIT;
