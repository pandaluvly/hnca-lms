import { Global, Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";

/**
 * Global module — mọi module domain (curriculum, cohorts, commercial, ...)
 * inject PrismaService thẳng, không phải import lại PrismaModule mỗi nơi.
 */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
