import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { MonitorsService } from './monitors.service.js';
import { CreateMonitorDto } from './dto/create-monitor.dto.js';
import { UpdateMonitorDto } from './dto/update-monitor.dto.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { JwtPayload } from '../auth/auth.types.js';

@ApiTags('Monitors')
@ApiBearerAuth('jwt')
@ApiUnauthorizedResponse({ description: 'Missing or invalid JWT' })
@Controller('monitors')
export class MonitorsController {
  constructor(private readonly monitorsService: MonitorsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a new monitor' })
  @ApiCreatedResponse({ description: 'Monitor created successfully' })
  create(@Body() dto: CreateMonitorDto, @CurrentUser() user: JwtPayload) {
    return this.monitorsService.create(dto, user.sub);
  }

  @Get()
  @ApiOperation({ summary: 'List all monitors for the authenticated user' })
  @ApiOkResponse({ description: 'Array of monitors' })
  findAll(@CurrentUser() user: JwtPayload) {
    return this.monitorsService.findAll(user.sub);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single monitor by ID' })
  @ApiOkResponse({ description: 'Monitor found' })
  @ApiNotFoundResponse({ description: 'Monitor not found' })
  @ApiForbiddenResponse({ description: 'Monitor belongs to another user' })
  findOne(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.monitorsService.findOne(id, user.sub);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a monitor' })
  @ApiOkResponse({ description: 'Monitor updated' })
  @ApiNotFoundResponse({ description: 'Monitor not found' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateMonitorDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.monitorsService.update(id, user.sub, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a monitor' })
  @ApiNoContentResponse({ description: 'Monitor deleted' })
  @ApiNotFoundResponse({ description: 'Monitor not found' })
  remove(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.monitorsService.remove(id, user.sub);
  }

  @Post(':id/check')
  @ApiOperation({ summary: 'Trigger an immediate health check for a monitor' })
  @ApiOkResponse({ description: 'Check result' })
  @ApiNotFoundResponse({ description: 'Monitor not found' })
  check(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.monitorsService.check(id, user.sub);
  }

  @Get(':id/history')
  @ApiOperation({ summary: 'Get check result history for a monitor' })
  @ApiOkResponse({ description: 'Array of check results' })
  @ApiNotFoundResponse({ description: 'Monitor not found' })
  getCheckHistory(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.monitorsService.getCheckHistory(id, user.sub);
  }

  @Get(':id/incidents')
  @ApiOperation({ summary: 'Get incidents for a monitor' })
  @ApiOkResponse({ description: 'Array of incidents' })
  @ApiNotFoundResponse({ description: 'Monitor not found' })
  getIncidents(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.monitorsService.getIncidents(id, user.sub);
  }
}
