import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';

export enum StatisticsWindow {
  HOUR_24 = '24h',
  DAY_7 = '7d',
  DAY_30 = '30d',
}

export const WINDOW_HOURS: Record<StatisticsWindow, number> = {
  [StatisticsWindow.HOUR_24]: 24,
  [StatisticsWindow.DAY_7]: 7 * 24,
  [StatisticsWindow.DAY_30]: 30 * 24,
};

export class StatisticsQueryDto {
  @ApiPropertyOptional({
    enum: StatisticsWindow,
    default: StatisticsWindow.HOUR_24,
    description: 'Time window over which to aggregate statistics',
    example: '24h',
  })
  @IsOptional()
  @IsEnum(StatisticsWindow)
  window?: StatisticsWindow = StatisticsWindow.HOUR_24;
}
