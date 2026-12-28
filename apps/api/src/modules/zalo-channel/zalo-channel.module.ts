import { Module } from "@nestjs/common";
import { AssistantModule } from "../assistant/assistant.module";
import { UsersModule } from "../users/users.module";
import { ZaloLinkModule } from "../zalo-link/zalo-link.module";
import { ZoomRecordingModule } from "../zoom-recording/zoom-recording.module";
import { ZaloChannelLinkController } from "./zalo-channel-link.controller";
import { ZaloChannelController } from "./zalo-channel.controller";
import { ZaloChannelVideoCatController } from "./zalo-channel-video-cat.controller";

@Module({
  imports: [UsersModule, AssistantModule, ZaloLinkModule, ZoomRecordingModule],
  controllers: [ZaloChannelController, ZaloChannelLinkController, ZaloChannelVideoCatController],
})
export class ZaloChannelModule {}
