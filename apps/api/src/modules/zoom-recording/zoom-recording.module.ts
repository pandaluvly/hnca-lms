import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { RecordingDownloadsService } from "./recording-downloads.service";
import { RecordingRiengService } from "./recording-rieng.service";
import { VideoCatController } from "./video-cat.controller";
import { VideoCatRepository } from "./video-cat.repository";
import { VideoCatService } from "./video-cat.service";
import { VideoChaptersRepository } from "./video-chapters.repository";
import { VideoChaptersService } from "./video-chapters.service";
import { ZoomRecordingController } from "./zoom-recording.controller";
import { ZoomRecordingRepository } from "./zoom-recording.repository";
import { ZoomRecordingService } from "./zoom-recording.service";

/**
 * Xem lại bản ghi cloud Zoom đã chép sang R2 (T8), chương của bản ghi (T12), staff tải file bản ghi và quản trị duyệt mốc cắt
 * đầu/cuối video (`VideoCatService` dùng chung với route Zalo "ok").
 */
@Module({
  imports: [AuthModule, StorageModule],
  controllers: [ZoomRecordingController, VideoCatController],
  providers: [
    ZoomRecordingRepository,
    ZoomRecordingService,
    RecordingDownloadsService,
    RecordingRiengService,
    VideoChaptersRepository,
    VideoChaptersService,
    VideoCatRepository,
    VideoCatService,
  ],
  exports: [VideoChaptersRepository, VideoChaptersService, VideoCatService],
})
export class ZoomRecordingModule {}
