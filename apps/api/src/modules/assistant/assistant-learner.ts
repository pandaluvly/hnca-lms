import { deriveTenGoi, type AssistantLearner } from "@hnca/assistant";

export { deriveTenGoi } from "@hnca/assistant";

export function toAssistantLearner(
  profile: { hoTen: string | null; danhXung: string | null } | null,
): AssistantLearner {
  return {
    danhXung: profile?.danhXung === "anh" || profile?.danhXung === "chi" ? profile.danhXung : null,
    tenGoi: deriveTenGoi(profile?.hoTen),
  };
}
