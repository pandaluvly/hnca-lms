import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ZaloStaffGroupsController } from "./zalo-staff-groups.controller";
import { ZaloStaffGroupsService } from "./zalo-staff-groups.service";

@Module({ imports: [AuthModule], controllers: [ZaloStaffGroupsController], providers: [ZaloStaffGroupsService] })
export class ZaloStaffGroupsModule {}
