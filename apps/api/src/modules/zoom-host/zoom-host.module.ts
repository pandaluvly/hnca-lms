import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ZoomHostController } from "./zoom-host.controller";
import { ZoomHostRepository } from "./zoom-host.repository";
import { ZoomHostService } from "./zoom-host.service";
import { ZoomJoinController } from "./zoom-join.controller";
import { ZoomJoinRepository } from "./zoom-join.repository";
import { ZoomJoinService } from "./zoom-join.service";
import { ZoomRuntime } from "./zoom-runtime";

/**
 * Vào phòng Zoom từ LMS: giảng viên chính "Bắt đầu dạy" (ZAK, host key, danh sách đang trong phòng; `.ai/DC-zoom-buoc-1.md`
 * QĐ6/QĐ7) và học viên/trợ giảng/kỹ thuật viên vào như người tham gia (`.ai/DC-zoom-t6-vao-hoc-web.md`).
 */
@Module({
  imports: [AuthModule],
  controllers: [ZoomHostController, ZoomJoinController],
  providers: [ZoomRuntime, ZoomHostRepository, ZoomHostService, ZoomJoinRepository, ZoomJoinService],
})
export class ZoomHostModule {}
