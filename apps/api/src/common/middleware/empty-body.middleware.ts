import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

/**
 * Express 5 để `req.body` là `undefined` khi request không có body. Hợp đồng của api là `{}`:
 * Canonical Request Hash (SPEC-cross-core-bot §7.1) băm `{}` khác với không có gì, nên key
 * idempotency đã lưu sẽ bị coi là payload khác; và DTO mọi trường tuỳ chọn sẽ từ chối request rỗng.
 */
@Injectable()
export class EmptyBodyMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    req.body ??= {};
    next();
  }
}
