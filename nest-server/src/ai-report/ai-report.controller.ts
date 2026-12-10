import { Controller, Get, Req, Query } from '@nestjs/common';
import { AiReportService } from './ai-report.service';
import { CustomRequest } from 'src/common/middlewares/firebase.middleware';
import type {
  WeeklyReportResponse,
  WeeklyReportSnapshotLookupResponse,
} from './report-generation';

@Controller('ai-report')
export class AiReportController {
  constructor(private readonly aiReportService: AiReportService) {}

  @Get('weekly/snapshot')
  async getWeeklyReportSnapshot(
    @Req() request: CustomRequest,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ): Promise<WeeklyReportSnapshotLookupResponse> {
    return await this.aiReportService.getWeeklyReportSnapshot({
      userEmail: request.userEmail,
      startDate,
      endDate,
    });
  }

  @Get('weekly')
  async getWeeklyReport(
    @Req() request: CustomRequest,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('refresh') refresh?: string,
  ): Promise<WeeklyReportResponse> {
    const shouldRefresh: boolean = refresh === 'true' || refresh === '1';
    return await this.aiReportService.getWeeklyReport({
      userEmail: request.userEmail,
      startDate,
      endDate,
      refresh: shouldRefresh,
    });
  }
}
