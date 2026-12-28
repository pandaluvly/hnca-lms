import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { ZoomRecordingModule } from "../zoom-recording/zoom-recording.module";
import { ZoomRuntime } from "../zoom-host/zoom-runtime";
import { ThuVienController } from "./thu-vien.controller";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import { ThuVienTuongTacController } from "./thu-vien-tuong-tac.controller";
import { ThuVienTuongTacRepository } from "./thu-vien-tuong-tac.repository";
import { ThuVienTuongTacService } from "./thu-vien-tuong-tac.service";
import { ThuVienAdminController, ThuVienDuyetController } from "./thu-vien-duyet.controller";
import { ThuVienDuyetRepository } from "./thu-vien-duyet.repository";
import { ThuVienDuyetService } from "./thu-vien-duyet.service";
import { ThuVienKhoService } from "./thu-vien-kho.service";
import { ThuVienVietController } from "./thu-vien-viet.controller";
import { ThuVienVietRepository } from "./thu-vien-viet.repository";
import { ThuVienVietService } from "./thu-vien-viet.service";
import { ThuVienRepository } from "./thu-vien.repository";
import { ThuVienService } from "./thu-vien.service";
import { ThuVienVideoRepository } from "./thu-vien-video.repository";
import { ThuVienVideoService } from "./thu-vien-video.service";
import { ThuVienAccessService } from "./thu-vien-access.service";

/** Mục Tài liệu — phần đọc (`.ai/DC-thu-vien-pr1-doc-bai.md` T2) và phần viết và duyệt (`.ai/DC-thu-vien-pr2-viet-duyet.md` T2, T3). `ThuVienService` được `McpModule` dùng cho tool `library_*`. */
@Module({
  imports: [AuthModule, StorageModule, ZoomRecordingModule],
  controllers: [ThuVienController, ThuVienTuongTacController, ThuVienVietController, ThuVienDuyetController, ThuVienAdminController],
  providers: [
    ZoomRuntime,
    ThuVienAccessService,
    ThuVienRepository,
    ThuVienService,
    ThuVienVideoRepository,
    ThuVienVideoService,
    ThuVienVietRepository,
    ThuVienVietService,
    ThuVienDuyetRepository,
    ThuVienDuyetService,
    ThuVienKhoService,
    ThuVienThongBaoService,
    ThuVienTuongTacRepository,
    ThuVienTuongTacService,
  ],
  exports: [ThuVienService, ThuVienAccessService, ThuVienTuongTacService],
})
export class ThuVienModule {}
