import { Injectable, PipeTransform } from "@nestjs/common";
import type { ZodSchema } from "zod";
import type { HncaErrorCode } from "../exceptions/error-codes";
import { HncaException } from "../exceptions/hnca.exception";

/**
 * §3.2 DTO & Validation Layer — Zod thay cho class-validator. Dùng theo route
 * (`@Body(new ZodValidationPipe(schema))`), không global, vì mỗi route cần
 * schema khác nhau.
 *
 * READ-IMPL-01 (§19.6b): mọi query schema phải `.strict()` — nếu schema
 * truyền vào KHÔNG strict với input có field lạ, Zod tự trả lỗi phù hợp vì
 * schema chưa `.strict()` không bị pipe này ép — trách nhiệm khai schema
 * đúng thuộc về caller, pipe chỉ đảm bảo lỗi được map đúng canonical format.
 */
@Injectable()
export class ZodValidationPipe<T> implements PipeTransform {
  constructor(
    private readonly schema: ZodSchema<T>,
    private readonly errorCode: HncaErrorCode = "VALIDATION_FAILED",
  ) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new HncaException({
        code: this.errorCode,
        message: "Request validation failed.",
        details: result.error.flatten(),
      });
    }
    return result.data;
  }
}
