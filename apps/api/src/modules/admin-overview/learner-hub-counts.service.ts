import { Injectable } from "@nestjs/common";
import { WebsiteOrdersAdminService } from "../website-orders/website-orders-admin.service";
import { ZaloLinkService } from "../zalo-link/zalo-link.service";
import { AdminOverviewRepository } from "./admin-overview.repository";

/** Số việc đang chờ trên từng thẻ của trang gom `/quan-tri/hoc-vien`. */
export interface LearnerHubCounts {
  /** Đơn `needs_review` — đúng số của `GET /v1/admin/website-orders/summary`, tab mặc định của `/quan-tri/don-website`. */
  website_orders_needs_review: number;
  /** Cùng vị từ `LEARNER_WITHOUT_CLASS_PREDICATE` với `GET /v1/admin/learners-without-class`. */
  learners_without_class: number;
  /** Số dòng `GET /v1/admin/zalo-link-requests?status=pending` trả về (danh sách đó không phân trang). */
  zalo_link_requests_pending: number;
}

/**
 * Ghép ba số đếm từ đúng hàm mà trang đích dùng để liệt kê, không viết luật lọc riêng: đơn website
 * qua `countNeedsReview`, học viên chưa có lớp qua `countLearnersWithoutClass`, yêu cầu Zalo bằng độ dài
 * của chính danh sách `listRequestsByStatus("pending")`.
 */
@Injectable()
export class LearnerHubCountsService {
  constructor(
    private readonly overviewRepository: AdminOverviewRepository,
    private readonly websiteOrders: WebsiteOrdersAdminService,
    private readonly zaloLink: ZaloLinkService,
  ) {}

  async getCounts(): Promise<LearnerHubCounts> {
    const [needsReview, learners, zaloPending] = await Promise.all([
      this.websiteOrders.countNeedsReview(),
      this.overviewRepository.countLearnersWithoutClass(),
      this.zaloLink.listRequestsByStatus("pending"),
    ]);
    return {
      website_orders_needs_review: needsReview,
      learners_without_class: Number(learners),
      zalo_link_requests_pending: zaloPending.length,
    };
  }
}
