import { Controller, Get, Inject } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Ctx, Public, RequirePermissions } from '../../shared/auth/decorators';
import { RequestContext } from '../../shared/auth/principal';
import { DATA_SOURCE } from '../../shared/infrastructure/tokens';

/** Saldo del comercio del token. "me" evita que el cliente pueda pedir el de otro. */
@Controller('v1/merchants/me')
export class BalanceController {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  @Get('balance')
  @RequirePermissions('balance:read')
  async balance(@Ctx() ctx: RequestContext) {
    const rows = await this.ds.query(
      `SELECT currency_code, balance_minor, updated_at FROM merchant_balance WHERE merchant_id = $1 ORDER BY currency_code`,
      [ctx.principal.merchantId],
    );
    return {
      merchantId: ctx.principal.merchantId,
      balances: rows.map((r: any) => ({ currency: r.currency_code, amount: Number(r.balance_minor), updatedAt: r.updated_at })),
    };
  }
}

@Controller('health')
export class HealthController {
  @Public()
  @Get()
  health() {
    return { status: 'ok' };
  }
}
