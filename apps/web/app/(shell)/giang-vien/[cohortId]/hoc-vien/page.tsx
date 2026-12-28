import { use } from "react";
import { StaffCohortStudentsScreen } from "@/components/staff/StaffCohortStudentsScreen";

export default function GiangVienCohortStudentsPage({ params }: { params: Promise<{ cohortId: string }> }) {
  const { cohortId } = use(params);
  return <StaffCohortStudentsScreen cohortId={cohortId} />;
}
