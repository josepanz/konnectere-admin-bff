import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '@konnectere/bff-kit';
import { UserAuth } from '../common/user-auth.js';
import { SystemService } from './system.service.js';

@ApiTags('system')
@Controller('system')
@UserAuth()
export class SystemController {
  constructor(private readonly system: SystemService) {}

  @Get('modules')
  @RequirePermissions('admin:system.read')
  @ApiOperation({
    summary: 'Estado de salud de cada BFF configurado en SYSTEM_MODULES (para el dashboard)',
  })
  async modules() {
    return { items: await this.system.modules() };
  }
}
