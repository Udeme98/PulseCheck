import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
} from 'class-validator';
import { MonitorStatus } from '@prisma/client';
import { IsMonitorUrl } from '../monitor-url.validator.js';

export class UpdateMonitorDto {
  @ApiPropertyOptional({ example: 'My Website' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  // ValidateIf skips only when the value is strictly undefined (field omitted),
  // which preserves partial-update behaviour. Explicit null and empty string
  // are NOT skipped, so @IsMonitorUrl() rejects them with a validation error.
  @ApiPropertyOptional({ example: 'https://example.com' })
  @ValidateIf((_, value) => value !== undefined)
  @IsMonitorUrl()
  url?: string;

  @ApiPropertyOptional({
    example: 600,
    description: 'Check interval in seconds (minimum 300)',
    minimum: 300,
  })
  @IsOptional()
  @IsInt()
  @Min(300)
  intervalSeconds?: number;

  @ApiPropertyOptional({ enum: MonitorStatus, example: MonitorStatus.PAUSED })
  @IsOptional()
  @IsEnum(MonitorStatus)
  status?: MonitorStatus;
}
