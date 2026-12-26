import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { AuthModule } from "./auth/auth.module";
import { HealthController } from "./health/health.controller";
import { MarketModule } from "./market/market.module";
import { NewsModule } from "./news/news.module";
import { PrismaModule } from "./prisma/prisma.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuthModule,
    MarketModule,
    NewsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
