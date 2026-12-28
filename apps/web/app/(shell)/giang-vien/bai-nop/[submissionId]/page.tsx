"use client";

import { use } from "react";
import { StaffSubmissionReview } from "@/components/staff/StaffSubmissionReview";

export default function BaiNopPage({ params }: { params: Promise<{ submissionId: string }> }) {
  const { submissionId } = use(params);
  return <StaffSubmissionReview submissionId={submissionId} />;
}
