import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IngestKnowledgeDocumentDeps } from "./ingest-knowledge-document.js";
import { runKnowledgePhase, type KnowledgePhaseDb, type KnowledgePhaseSummary } from "./knowledge-phase.js";
import type { RepoImageStore } from "./r2-image-store.js";

// Kiểm dây nối của pha kho (thứ tự bước, cộng dồn bộ đếm, lỗi bài đội không chặn bước nạp). Đường ghi Postgres thật của bước
// bài đội nằm ở `repo-bai-viet-sync.integration.spec.ts`.
function freshSummary(): KnowledgePhaseSummary {
  return {
    knowledgeDocumentsIngested: 0,
    knowledgeDocumentsFailed: 0,
    embeddingCallsSaved: 0,
    embeddingCallsMade: 0,
    repoAdded: 0,
    repoReplaced: 0,
    repoRemoved: 0,
    repoRetired: 0,
    repoSyncSkipped: 0,
    baiVietCreated: 0,
    baiVietUpdated: 0,
    baiVietRemoved: 0,
    baiVietImagesUploaded: 0,
    baiVietImagesPresent: 0,
    errors: [],
  };
}

const images: RepoImageStore = { exists: async () => false, put: async () => undefined };

function makeDb(calls: string[], overrides: Partial<KnowledgePhaseDb> = {}): KnowledgePhaseDb {
  return {
    withRepoSyncLock: async (fn) => ({ locked: true, value: await fn() }),
    findLiveRepoDocuments: async () => [],
    addRepoDocument: async () => {
      calls.push("kho.add");
      return 1n;
    },
    retireRepoDocument: async () => true,
    findKnowledgeDocumentsToIngest: async () => {
      calls.push("kho.ingest");
      return [];
    },
    markKnowledgeDocumentIngest: async () => undefined,
    dongBoBaiDoi: async (repoPath) => {
      calls.push(`bai.dong_bo:${repoPath}`);
      return "tao";
    },
    goBaiDoiVang: async (conLai) => {
      calls.push(`bai.go_vang:${conLai.join(",")}`);
      return ["X1-da-mat.md"];
    },
    ...overrides,
  };
}

describe("runKnowledgePhase — bước bài đội", () => {
  it("chạy bước bài đội sau bước kho và trước bước nạp, cộng dồn bộ đếm", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kho-phase-"));
    try {
      await writeFile(join(dir, "A1-mot-bai.md"), "# Một bài\n\nNội dung.\n");
      const calls: string[] = [];
      const summary = freshSummary();
      await runKnowledgePhase(makeDb(calls), {} as IngestKnowledgeDocumentDeps, dir, summary, { images });
      assert.deepEqual(calls, ["kho.add", "bai.dong_bo:A1-mot-bai.md", "bai.go_vang:A1-mot-bai.md", "kho.ingest"]);
      assert.equal(summary.baiVietCreated, 1);
      assert.equal(summary.baiVietRemoved, 1);
      assert.deepEqual(summary.errors, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("không truyền baiViet ⇒ không đụng bài đội", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kho-phase-"));
    try {
      await writeFile(join(dir, "A1-mot-bai.md"), "# Một bài\n\nNội dung.\n");
      const calls: string[] = [];
      await runKnowledgePhase(makeDb(calls), {} as IngestKnowledgeDocumentDeps, dir, freshSummary());
      assert.deepEqual(calls, ["kho.add", "kho.ingest"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("khoá đồng bộ repo đang do tiến trình khác giữ (bước kho bị bỏ qua) ⇒ không đồng bộ bài đội, không gỡ bài nào, vẫn chạy bước nạp", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kho-phase-"));
    try {
      await writeFile(join(dir, "A1-mot-bai.md"), "# Một bài\n\nNội dung.\n");
      const calls: string[] = [];
      const summary = freshSummary();
      const db = makeDb(calls, { withRepoSyncLock: async () => ({ locked: false }) });
      await runKnowledgePhase(db, {} as IngestKnowledgeDocumentDeps, dir, summary, { images });
      assert.deepEqual(calls, ["kho.ingest"], "không thêm kho, không đụng bài đội, không gỡ bài");
      assert.equal(summary.repoSyncSkipped, 1);
      assert.equal(summary.baiVietCreated + summary.baiVietUpdated + summary.baiVietRemoved, 0);
      assert.deepEqual(summary.errors, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("không có thư mục bài (KHO_REPO_DIR không đặt) ⇒ không đồng bộ kho, không đụng bài đội, không gỡ bản cũ, vẫn nạp", async () => {
    const calls: string[] = [];
    const summary = freshSummary();
    const db = makeDb(calls, {
      withRepoSyncLock: async () => {
        calls.push("kho.khoa");
        return { locked: false };
      },
      findLiveRepoDocuments: async () => {
        calls.push("kho.tim_song");
        return [];
      },
    });
    await runKnowledgePhase(db, {} as IngestKnowledgeDocumentDeps, undefined, summary, { images });
    assert.deepEqual(calls, ["kho.ingest"]);
    assert.equal(summary.repoSyncSkipped, 0);
    assert.deepEqual(summary.errors, []);
  });

  it("lỗi bài đội vào tóm tắt nhưng không chặn bước nạp của kho", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kho-phase-"));
    try {
      await writeFile(join(dir, "A1-mot-bai.md"), "# Một bài\n\nNội dung.\n");
      const calls: string[] = [];
      const summary = freshSummary();
      const db = makeDb(calls, {
        dongBoBaiDoi: async () => {
          throw Object.assign(new Error("nội dung bài không được lộ"), { code: "23505" });
        },
        goBaiDoiVang: async () => {
          throw new Error("hỏng");
        },
      });
      await runKnowledgePhase(db, {} as IngestKnowledgeDocumentDeps, dir, summary, { images });
      assert.deepEqual(summary.errors, [
        "repo_bai_sync sync_failed file=A1-mot-bai.md code=23505",
        "repo_bai_sync remove_failed code=Error",
      ]);
      assert.ok(calls.includes("kho.ingest"));
      assert.ok(!summary.errors.join(" ").includes("không được lộ"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
