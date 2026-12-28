import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { AdminCourseCatalogFlagController, AdminCourseThumbnailController, CatalogController } from "./catalog.controller";
import { CatalogRepository } from "./catalog.repository";

/** Trang "Khóa học" của học viên + công tắc quản trị (`.ai/DC-khoa-hoc-danh-muc.md`). */
@Module({
  imports: [AuthModule, StorageModule],
  controllers: [CatalogController, AdminCourseCatalogFlagController, AdminCourseThumbnailController],
  providers: [CatalogRepository],
})
export class CatalogModule {}
