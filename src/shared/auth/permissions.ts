/**
 * Mismo modelo de roles que la API de pagos (los emite el mismo IdP), pero este servicio
 * solo expone un permiso. Si mañana se agregan permisos, se agregan aquí.
 */
export const PERMISSIONS = ['balance:read'] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Readonly<Record<string, readonly Permission[]>> = {
  colaborador: [],
  auditor: ['balance:read'],
  gerente: ['balance:read'],
  api_client: [],
};

export function permissionsFor(roles: readonly string[]): Set<Permission> {
  const result = new Set<Permission>();
  for (const role of roles) for (const p of ROLE_PERMISSIONS[role] ?? []) result.add(p);
  return result;
}
