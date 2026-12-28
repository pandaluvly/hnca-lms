import { Body, Controller, Header, HttpCode, Param, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { Public } from "../../common/decorators/public.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { toFieldErrors, websiteOrderBodySchema } from "./dto/website-order.dto";
import { websiteOrderWithdrawBodySchema } from "./dto/website-order-withdraw.dto";
import { WebsiteOrderSignatureGuard } from "./website-order-signature.guard";
import { WebsiteOrderWithdrawService } from "./website-order-withdraw.service";
import { WebsiteOrdersService } from "./website-orders.service";
import type { WebsiteOrderDisposition, WebsiteOrderPartnerStatus, WebsiteOrderReviewReason } from "./website-orders.types";

interface WebsiteOrderResponse {
  success: true;
  data: {
    ma_don_hang: string;
    trang_thai: WebsiteOrderPartnerStatus;
    ly_do_review: WebsiteOrderReviewReason | null;
  };
}

interface WebsiteOrderWithdrawResponse {
  success: true;
  data: { ma_don_hang: string; trang_thai: "withdrawn" };
}

const STATUS_BY_DISPOSITION: Record<WebsiteOrderDisposition, number> = {
  created: 201,
  parked: 202,
  replayed: 200,
};

/**
 * Server-to-server intake for paid orders from the partner website (`.ai/DR-website-paid-orders.md`).
 * The only caller is the partner's backend; it authenticates with `WebsiteOrderSignatureGuard`, not
 * with a Better Auth session.
 */
@Controller("integrations/website")
@UseGuards(WebsiteOrderSignatureGuard)
export class WebsiteOrdersController {
  constructor(
    private readonly websiteOrdersService: WebsiteOrdersService,
    private readonly withdrawService: WebsiteOrderWithdrawService,
  ) {}

  /**
   * `POST /v1/integrations/website/orders` — the partner website's server has no user session;
   * the request is authenticated by an HMAC signature over the raw body with a timestamp
   * (`WebsiteOrderSignatureGuard`), and the route answers 503 while the secret is unset.
   * 201 processed · 202 stored as `needs_review` (do not retry) · 200 replay of a stored order.
   */
  @Public()
  @Post("orders")
  @Header("Cache-Control", "no-store")
  async receive(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WebsiteOrderResponse> {
    const parsed = websiteOrderBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new HncaException({
        code: "UNPROCESSABLE_ENTITY",
        message: "Website order validation failed.",
        details: { fields: toFieldErrors(parsed.error) },
      });
    }

    const outcome = await this.websiteOrdersService.receive(
      body as Prisma.InputJsonObject,
      parsed.data,
      req.correlationId,
    );
    res.status(STATUS_BY_DISPOSITION[outcome.disposition]);
    return {
      success: true,
      data: {
        ma_don_hang: outcome.maDonHang,
        trang_thai: outcome.trangThai,
        ly_do_review: outcome.lyDoReview,
      },
    };
  }

  /**
   * `POST /v1/integrations/website/orders/:maDonHang/withdraw` — the partner deletes a free (0đ) order
   * and asks hnca to withdraw its enrollment (`WebsiteOrderWithdrawService`). Same signature guard as
   * the intake. 200 withdrawn, also when it was already withdrawn; 404 not received; 409 paid, in use
   * or not withdrawable; 422 bad body or `ma_don_hang` differing from the path.
   */
  @Public()
  @Post("orders/:maDonHang/withdraw")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async withdraw(
    @Param("maDonHang") maDonHang: string,
    @Body() body: unknown,
  ): Promise<WebsiteOrderWithdrawResponse> {
    const parsed = websiteOrderWithdrawBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new HncaException({
        code: "UNPROCESSABLE_ENTITY",
        message: "Website order withdrawal validation failed.",
        details: { fields: toFieldErrors(parsed.error) },
      });
    }
    if (parsed.data.ma_don_hang !== maDonHang) {
      throw new HncaException({
        code: "UNPROCESSABLE_ENTITY",
        message: "Website order withdrawal validation failed.",
        details: { fields: [{ field: "ma_don_hang", code: "path_mismatch" }] },
      });
    }

    await this.withdrawService.withdraw(parsed.data.ma_don_hang, parsed.data.ly_do);
    return { success: true, data: { ma_don_hang: parsed.data.ma_don_hang, trang_thai: "withdrawn" } };
  }
}
