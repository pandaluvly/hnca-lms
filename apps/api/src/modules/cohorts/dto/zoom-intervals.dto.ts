import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/** Tối đa số khoảng Zoom một lần gán / bỏ gán. */
export const MAX_ZOOM_INTERVALS_PER_CALL = 50;

const intervalIdsSchema = z
  .array(positiveIdString("interval_ids must be positive integer ids"))
  .min(1)
  .max(MAX_ZOOM_INTERVALS_PER_CALL)
  .refine((ids) => new Set(ids).size === ids.length, "interval_ids must not repeat");

/** Body của `POST /v1/cohort-sessions/:id/zoom-intervals/assign`. */
export const assignZoomIntervalsBodySchema = z
  .object({
    interval_ids: intervalIdsSchema,
    enrollment_id: positiveIdString("enrollment_id must be a positive integer id"),
  })
  .strict();
export type AssignZoomIntervalsBody = z.infer<typeof assignZoomIntervalsBodySchema>;

/** Body của `POST /v1/cohort-sessions/:id/zoom-intervals/unassign`. */
export const unassignZoomIntervalsBodySchema = z
  .object({
    interval_ids: intervalIdsSchema,
  })
  .strict();
export type UnassignZoomIntervalsBody = z.infer<typeof unassignZoomIntervalsBodySchema>;
