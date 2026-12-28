import type { WebsiteOrdersAdminService } from "../website-orders/website-orders-admin.service";
import type { ZaloLinkService } from "../zalo-link/zalo-link.service";
import type { AdminOverviewRepository } from "./admin-overview.repository";
import { LearnerHubCountsService } from "./learner-hub-counts.service";

function build(overrides: {
  needsReview?: () => Promise<number>;
  learners?: () => Promise<bigint>;
  zalo?: (status: string) => Promise<unknown[]>;
}) {
  const countNeedsReview = jest.fn(overrides.needsReview ?? (async () => 0));
  const countLearnersWithoutClass = jest.fn(overrides.learners ?? (async () => BigInt(0)));
  const listRequestsByStatus = jest.fn(overrides.zalo ?? (async () => []));
  const service = new LearnerHubCountsService(
    { countLearnersWithoutClass } as unknown as AdminOverviewRepository,
    { countNeedsReview } as unknown as WebsiteOrdersAdminService,
    { listRequestsByStatus } as unknown as ZaloLinkService,
  );
  return { service, countNeedsReview, countLearnersWithoutClass, listRequestsByStatus };
}

describe("LearnerHubCountsService", () => {
  test("ghép ba số từ đúng hàm của trang đích; Zalo hỏi đúng trạng thái pending và đếm số dòng", async () => {
    const { service, listRequestsByStatus } = build({
      needsReview: async () => 2,
      learners: async () => BigInt(3),
      zalo: async () => [{ id: BigInt(1) }, { id: BigInt(2) }, { id: BigInt(3) }, { id: BigInt(4) }],
    });
    await expect(service.getCounts()).resolves.toEqual({
      website_orders_needs_review: 2,
      learners_without_class: 3,
      zalo_link_requests_pending: 4,
    });
    expect(listRequestsByStatus).toHaveBeenCalledTimes(1);
    expect(listRequestsByStatus).toHaveBeenCalledWith("pending");
  });

  test("bigint của COUNT(*) đổi sang number, không để lọt bigint ra JSON", async () => {
    const { service } = build({ learners: async () => BigInt(12) });
    const counts = await service.getCounts();
    expect(typeof counts.learners_without_class).toBe("number");
    expect(counts.learners_without_class).toBe(12);
  });

  test("một nguồn lỗi ⇒ cả lời gọi lỗi, không trả số 0 thay cho số chưa đếm được", async () => {
    const { service } = build({ zalo: async () => Promise.reject(new Error("db down")) });
    await expect(service.getCounts()).rejects.toThrow("db down");
  });
});
