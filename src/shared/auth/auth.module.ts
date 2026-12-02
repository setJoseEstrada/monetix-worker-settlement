import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard, PermissionsGuard } from './guards';
import { JwtVerifier } from './jwt-verifier';

/**
 * Sin rate limit propio: el único endpoint es de lectura y de bajo volumen; el límite por IP
 * lo pone el WAF del ALB. Si crece, se agrega el mismo RateLimitGuard de la API (Redis).
 */
@Module({
  providers: [JwtVerifier, { provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_GUARD, useClass: PermissionsGuard }],
  exports: [JwtVerifier],
})
export class AuthModule {}
