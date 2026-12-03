import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import { IsMonitorUrl } from '../monitor-url.validator.js';

export class CreateMonitorDto {
  @ApiProperty({ example: 'My Website' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiProperty({ example: 'https://example.com' })
  @IsMonitorUrl()
  url!: string;

  @ApiPropertyOptional({
    example: 300,
    description: 'Check interval in seconds (minimum 300)',
    minimum: 300,
  })
  @IsOptional()
  @IsInt()
  @Min(300)
  intervalSeconds?: number;
}
