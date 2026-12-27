import { getEnvConfig } from '../../config/env.ts';

export class TenantIsolationError extends Error {
  readonly status = 403;
  constructor(message = 'Violação de isolamento entre barbearias detectada.') {
    super(message);
    this.name = 'TenantIsolationError';
  }
}

export class ConflictError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class ValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class NotFoundError extends Error {
  readonly status = 404;
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export function assertTenantOwnership(expectedShopId: number, actualShopId: number | null | undefined, entityLabel = 'registro'): void {
  if (!Number.isInteger(expectedShopId) || expectedShopId <= 0) {
    throw new TenantIsolationError(`Estabelecimento inválido para ${entityLabel}.`);
  }
  if (actualShopId !== expectedShopId) {
    throw new TenantIsolationError(`Acesso negado: ${entityLabel} pertence a outro estabelecimento.`);
  }
}

export function assertIntegerCents(value: number, fieldName: string, allowNegative = false): number {
  if (!Number.isInteger(value)) {
    throw new ValidationError(`O campo ${fieldName} deve ser expresso em centavos inteiros.`);
  }
  if (!allowNegative && value < 0) {
    throw new ValidationError(`O campo ${fieldName} não pode ser negativo.`);
  }
  return value;
}

export function assertNonProductionFirestoreTarget(): void {
  const cfg = getEnvConfig();
  if (cfg.isProduction && !cfg.allowProductionFirestore) {
    throw new Error(
      'Bloqueio de segurança: produção com Firebase Firestore aguarda liberação explícita após homologação oficial (ALLOW_PRODUCTION_FIRESTORE=true).',
    );
  }
}

export function assertNoRawBase64Image(value: string | null | undefined, fieldName = 'photoUrl'): void {
  if (!value) return;
  if (value.trim().toLowerCase().startsWith('data:image/')) {
    throw new ValidationError(
      `O campo ${fieldName} não aceita Base64 bruto no Firestore; utilize o StorageProvider.`,
    );
  }
}
