import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { SttJobsController } from "./stt-jobs.controller";
import { SttJobsRepository } from "./stt-jobs.repository";
import { SttJobsService } from "./stt-jobs.service";
import { SttServiceTokenGuard } from "./stt-service-token.guard";
import { StaffTranscriptController, StudentTranscriptController } from "./transcripts.controller";
import { TranscriptsRepository } from "./transcripts.repository";
import { TranscriptsService } from "./transcripts.service";

/**
 * Chuyển chữ tiếng lớp (`.ai/DC-zoom-buoc-1.md` T9a): bốn route cho dịch vụ `apps/stt` nhận việc và báo kết quả,
 * hai route đọc VTT cho học viên và staff. `R2Client` đến từ `StorageModule`.
 */
@Module({
  imports: [AuthModule, StorageModule],
  controllers: [SttJobsController, StudentTranscriptController, StaffTranscriptController],
  providers: [SttServiceTokenGuard, SttJobsRepository, SttJobsService, TranscriptsRepository, TranscriptsService],
})
export class SttModule {}
