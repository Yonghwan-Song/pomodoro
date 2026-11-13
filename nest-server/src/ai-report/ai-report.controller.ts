import { Controller, Get, Post, Body, Param, Req, Query } from '@nestjs/common';
import { AiReportService } from './ai-report.service';
import { CustomRequest } from 'src/common/middlewares/firebase.middleware';
import { WeeklyAiReportResponse } from './legacy/dto/weekly-report-response.dto';

@Controller('ai-report')
export class AiReportController {
  constructor(private readonly aiReportService: AiReportService) {}

  @Post('weekly/experiments')
  createWeeklyExperiment(
    @Req() request: CustomRequest,
    @Body('startDate') startDate?: string,
    @Body('endDate') endDate?: string,
  ) {
    return this.aiReportService.createWeeklyExperiment(
      request.userEmail,
      startDate,
      endDate,
    );
  }

  @Get('weekly/experiments/:id')
  getWeeklyExperiment(@Req() request: CustomRequest, @Param('id') id: string) {
    return this.aiReportService.getWeeklyExperiment(request.userEmail, id);
  }

  @Get('weekly')
  async getWeeklyReport(
    @Req() request: CustomRequest,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ): Promise<WeeklyAiReportResponse> {
    return await this.aiReportService.getWeeklyReport(
      request.userEmail,
      startDate,
      endDate,
    );
  }
}
