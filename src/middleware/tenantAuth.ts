import type { FinanceConfig, PermissionMatrix, TeamRole } from '../types/index.ts';
import { OWNER_PERMISSIONS, resolveEffectivePermissions, resolveFinanceConfig } from '../utils/erpFinance.ts';
import { isSubscriptionBlocked } from '../utils/finance.ts';
import type { BarbershopEntity, DatabaseContext } from '../database/interfaces/repositories.ts';
import { getDatabaseContext } from '../database/repositories/factory.ts';

export class TenantPermissionError extends Error {
  readonly status = 403;
  readonly code = 'TENANT_PERMISSION_DENIED';

  constructor(message = 'Acesso negado para esta operação neste estabelecimento.') {
    super(message);
    this.name = 'TenantPermissionError';
  }
}

export class TenantSubscriptionError extends Error {
  readonly status = 402;
  readonly code = 'SUBSCRIPTION_EXPIRED';

  constructor(message = 'Sua assinatura expirou. Regularize na aba Assinatura para continuar.') {
    super(message);
    this.name = 'TenantSubscriptionError';
  }
}

export interface AuthorizedTenantContext {
  role: TeamRole;
  permissions: PermissionMatrix;
  config: FinanceConfig;
  professionalId: number | null;
  isOwner: boolean;
}

const ASSIGNABLE_TEAM_ROLES: TeamRole[] = ['manager', 'financial', 'auditor', 'reception', 'barber'];

/**
 * Centralized fail-closed multi-tenant authorization gate.
 *
 * Security invariants enforced:
 * 1. Only authenticated userId > 0 passes.
 * 2. Only `shop.ownerId === userId` obtains `'owner'` role & `OWNER_PERMISSIONS`.
 * 3. Any other user MUST have an active (`isActive === true`) row in `teamMembers` scoped to `shop.id`.
 *    Absence of membership NEVER falls back to owner permissions — it always throws 403 `TenantPermissionError`.
 * 4. Optional active subscription gate (`requireActiveSubscription`) blocks expired tenants cleanly with 402.
 */
export async function authorizeTenantOperation(params: {
  userId: number | null | undefined;
  shop: Pick<
    BarbershopEntity,
    'id' | 'ownerId' | 'financeConfigJson' | 'isDemo' | 'subscriptionStatus' | 'subscriptionExpiresAt'
  >;
  requiredPermission?: keyof PermissionMatrix;
  requireActiveSubscription?: boolean;
  customDenyMessage?: string;
  ctx?: DatabaseContext;
}): Promise<AuthorizedTenantContext> {
  const userId = Number(params.userId ?? 0);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new TenantPermissionError('Sessão de usuário inválida para acessar este estabelecimento.');
  }

  if (
    params.requireActiveSubscription &&
    isSubscriptionBlocked({
      isDemo: Boolean(params.shop.isDemo),
      subscriptionStatus: params.shop.subscriptionStatus as 'active',
      subscriptionExpiresAt:
        params.shop.subscriptionExpiresAt instanceof Date
          ? params.shop.subscriptionExpiresAt.toISOString()
          : String(params.shop.subscriptionExpiresAt),
    })
  ) {
    throw new TenantSubscriptionError();
  }

  const config = resolveFinanceConfig(params.shop.financeConfigJson);

  if (userId === params.shop.ownerId) {
    return {
      role: 'owner',
      permissions: { ...OWNER_PERMISSIONS },
      config,
      professionalId: null,
      isOwner: true,
    };
  }

  const ctx = params.ctx ?? getDatabaseContext();
  const member = await ctx.team.findActiveByUser(params.shop.id, userId);
  if (!member || !member.isActive || member.barbershopId !== params.shop.id) {
    throw new TenantPermissionError(
      'Usuário não pertence à equipe ativa deste estabelecimento.',
    );
  }

  const role: TeamRole = ASSIGNABLE_TEAM_ROLES.includes(member.role as TeamRole)
    ? (member.role as TeamRole)
    : 'barber';

  const permissions = resolveEffectivePermissions(
    role,
    config,
    member.permissionsJson as Partial<PermissionMatrix> | null,
  );

  if (params.requiredPermission && !permissions[params.requiredPermission]) {
    throw new TenantPermissionError(
      params.customDenyMessage ||
        'Seu perfil de acesso não possui permissão para executar esta operação.',
    );
  }

  return {
    role,
    permissions,
    config,
    professionalId: member.professionalId ?? null,
    isOwner: false,
  };
}
