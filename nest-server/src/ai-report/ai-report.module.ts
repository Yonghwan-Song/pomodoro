import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AiReportController } from './ai-report.controller';
import { AiReportService } from './ai-report.service';
import { PgModule } from 'src/postgresql/pg.module';

@Module({
  imports: [ConfigModule, PgModule],
  controllers: [AiReportController],
  providers: [AiReportService],
  exports: [AiReportService],
})
export class AiReportModule {}
