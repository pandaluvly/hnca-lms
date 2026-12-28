import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { renderWithRouter } from "@/test/kit.js";
import { SurveyCard } from "./SurveyCard.js";

function renderCard(open: boolean, submitted: boolean) {
  globalThis.fetch = (async () => new Response(JSON.stringify({ success: true, data: { assignment_id: "1", open, submitted, intro: "", thank_you: "", questions: [], sessions: [] } }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  renderWithRouter(<SurveyCard cohortId={12} />);
}

test("thẻ khảo sát chỉ hiện khi khảo sát đã mở và chưa gửi", async () => {
  try {
    renderCard(true, false);
    await waitFor(() => assert.equal(screen.getByRole("link", { name: "Gửi góp ý" }).getAttribute("href"), "/lop-cua-toi/12/khao-sat"));
    cleanup();
    renderCard(false, false);
    await waitFor(() => assert.ok(screen.queryByRole("link", { name: "Gửi góp ý" }) === null));
    cleanup();
    renderCard(true, true);
    await waitFor(() => assert.ok(screen.queryByRole("link", { name: "Gửi góp ý" }) === null));
  } finally { cleanup(); }
});
