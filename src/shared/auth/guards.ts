import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC, REQUIRED_PERMISSIONS } from './decorators';
import { InvalidTokenError, JwtVerifier } from './jwt-verifier';
import { Permission } from './permissions';
import { Principal } from './principal';

/** ¿Quién eres? JWT RS256 verificado con la llave pública del IdP. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly verifier: JwtVerifier) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Falta el token Bearer');
    try {
      req.principal = this.verifier.verify(header.slice(7));
      return true;
    } catch (e) {
      if (e instanceof InvalidTokenError) throw new UnauthorizedException('Token inválido o expirado');
      throw e;
    }
  }
}

/** ¿Puedes? Deny by default: un endpoint sin @RequirePermissions responde 403. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const required = this.reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS, [context.getHandler(), context.getClass()]);
    if (!required || required.length === 0) throw new ForbiddenException('Endpoint sin permisos declarados');
    const principal: Principal = context.switchToHttp().getRequest().principal;
    const missing = required.filter((p) => !principal.permissions.has(p));
    if (missing.length > 0) throw new ForbiddenException(`Permiso requerido: ${missing.join(', ')}`);
    return true;
  }
}
