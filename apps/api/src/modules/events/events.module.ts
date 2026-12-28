import { Global, Module } from "@nestjs/common";
import { OutboxWriterService } from "./outbox-writer.service";

/**
 * Global vì mọi domain module (Phase 2+) cần emit event trong transaction
 * của chính nó — tránh mỗi module phải import lại EventsModule thủ công.
 */
@Global()
@Module({
  providers: [OutboxWriterService],
  exports: [OutboxWriterService],
})
export class EventsModule {}
