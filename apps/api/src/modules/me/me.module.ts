import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CohortsModule } from "../cohorts/cohorts.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { StorageModule } from "../storage/storage.module";
import { SubmissionsModule } from "../submissions/submissions.module";
import { ThuVienModule } from "../thu-vien/thu-vien.module";
import { UsersModule } from "../users/users.module";
import { MeController } from "./me.controller";

/**
 * Chỉ có controller — không có service/repository riêng.
 *
 * Có lý do: mỗi bảng có đúng một module sở hữu (§4 Ownership Matrix). `/v1/me/*` là bề mặt
 * ĐỌC gom nhiều miền (hồ sơ, enrollment, buổi học), nên nó **mượn service của module sở hữu**
 * thay vì tự query — nếu không, `he_thong.nguoi_dung` sẽ có hai nơi cùng đọc và quy ước
 * ownership vỡ ngay từ endpoint đầu tiên.
 *
 * `AuthModule` PHẢI có trong `imports`: `AuthGuard` cần `AuthService` + `HNCA_AUTH` qua DI mà
 * `AuthModule` KHÔNG `@Global()`. Thiếu nó thì Nest ném lỗi resolve lúc khởi động — mà unit
 * test dựng controller bằng `new` sẽ KHÔNG bao giờ thấy (review độc lập bắt 2026-09-05; cùng
 * loại lỗi "test chứng minh một cái dây khác với dây chạy thật" của nợ N8).
 *
 * `SubmissionsModule` thêm ở B-WEB-T2 (R-05/R-06) — mượn `SubmissionsService` đã export sẵn
 * (`SubmissionsModule` tự kéo theo `AuthModule`/`StorageModule` của riêng nó, không trùng lặp
 * import ở đây).
 *
 * `NotificationsModule` thêm ở B-WEB-T4 (R-08 + hai lệnh đánh dấu đã đọc, DR-web-hoc-vien-v1
 * D7) — mượn `NotificationsService` đã export sẵn, module đó KHÔNG tự kéo theo `AuthModule`
 * (nó không dùng guard) nên không dư import.
 */
@Module({
  imports: [
    AuthModule,
    UsersModule,
    EnrollmentModule,
    CohortsModule,
    SubmissionsModule,
    NotificationsModule,
    StorageModule,
    ThuVienModule,
  ],
  controllers: [MeController],
})
export class MeModule {}
