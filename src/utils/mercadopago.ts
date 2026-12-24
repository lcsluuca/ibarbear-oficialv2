import crypto from 'node:crypto';

export interface MercadoPagoSignatureCheckInput {
  signatureHeader: string;
  requestId: string;
  dataId: string;
  webhookSecret: string;
  nowMs?: number;
  toleranceSeconds?: number;
}

export interface MercadoPagoSignatureCheckResult {
  valid: boolean;
  reason?: 'missing_header' | 'missing_parts' | 'missing_data_id' | 'expired_timestamp' | 'invalid_hmac';
  timestampSec?: number;
}

export function verifyMercadoPagoSignature(
  input: MercadoPagoSignatureCheckInput,
): MercadoPagoSignatureCheckResult {
  const {
    signatureHeader,
    requestId,
    dataId,
    webhookSecret,
    nowMs = Date.now(),
    toleranceSeconds = 900,
  } = input;

  if (!signatureHeader || !signatureHeader.trim()) {
    return { valid: false, reason: 'missing_header' };
  }
  if (!dataId || !dataId.trim()) {
    return { valid: false, reason: 'missing_data_id' };
  }

  const parts: Record<string, string> = {};
  for (const segment of signatureHeader.split(',')) {
    const idx = segment.indexOf('=');
    if (idx <= 0) continue;
    const key = segment.slice(0, idx).trim();
    const value = segment.slice(idx + 1).trim();
    if (key && value) parts[key] = value;
  }

  const tsRaw = parts['ts'];
  const v1 = parts['v1'];
  if (!tsRaw || !v1 || !/^\d+$/.test(tsRaw)) {
    return { valid: false, reason: 'missing_parts' };
  }

  const tsNum = Number(tsRaw);
  // Normalize ms vs seconds if Mercado Pago ever sends ms, standard is seconds
  const tsSec = tsNum > 1_000_000_000_000 ? Math.floor(tsNum / 1000) : tsNum;
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - tsSec) > toleranceSeconds) {
    return { valid: false, reason: 'expired_timestamp', timestampSec: tsSec };
  }

  const manifest = `id:${dataId.trim()};request-id:${requestId.trim()};ts:${tsRaw};`;
  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(manifest)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(v1.toLowerCase(), 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return { valid: false, reason: 'invalid_hmac', timestampSec: tsSec };
  }

  return { valid: true, timestampSec: tsSec };
}

export interface MercadoPagoPaymentValidationInput {
  paymentStatus: string;
  currencyId?: string;
  transactionAmount?: number;
  collectorId?: string | number | null;
  expectedAmountCents: number;
  expectedCurrency?: string;
  expectedCollectorId?: string;
  currentLocalStatus: string;
}

export interface MercadoPagoPaymentValidationResult {
  allowed: boolean;
  nextStatus: 'approved' | 'rejected' | 'refunded' | 'canceled' | 'pending';
  reason?: string;
}

export function validateMercadoPagoPaymentMatch(
  input: MercadoPagoPaymentValidationInput,
): MercadoPagoPaymentValidationResult {
  const expectedCurrency = (input.expectedCurrency || 'BRL').toUpperCase();
  const mappedStatus: MercadoPagoPaymentValidationResult['nextStatus'] =
    input.paymentStatus === 'approved'
      ? 'approved'
      : input.paymentStatus === 'rejected'
        ? 'rejected'
        : input.paymentStatus === 'refunded' || input.paymentStatus === 'charged_back'
          ? 'refunded'
          : input.paymentStatus === 'cancelled'
            ? 'canceled'
            : 'pending';

  // Out-of-order protection: do not downgrade an already approved record to pending/rejected
  if (input.currentLocalStatus === 'approved' && mappedStatus !== 'refunded') {
    return {
      allowed: false,
      nextStatus: 'approved',
      reason: 'already_approved_idempotent',
    };
  }

  if (mappedStatus !== 'approved') {
    return { allowed: true, nextStatus: mappedStatus };
  }

  const actualCurrency = (input.currencyId || '').trim().toUpperCase();
  if (actualCurrency !== expectedCurrency) {
    return {
      allowed: false,
      nextStatus: 'pending',
      reason: `currency_mismatch:${actualCurrency || 'missing'}`,
    };
  }

  const receivedCents = Math.round((input.transactionAmount ?? 0) * 100);
  if (receivedCents < input.expectedAmountCents) {
    return {
      allowed: false,
      nextStatus: 'pending',
      reason: `amount_mismatch:${receivedCents}<${input.expectedAmountCents}`,
    };
  }

  if (input.expectedCollectorId && input.expectedCollectorId.trim()) {
    const actualCollector =
      input.collectorId !== undefined && input.collectorId !== null ? String(input.collectorId).trim() : '';
    if (!actualCollector || actualCollector !== input.expectedCollectorId.trim()) {
      return {
        allowed: false,
        nextStatus: 'pending',
        reason: 'collector_mismatch',
      };
    }
  }

  return { allowed: true, nextStatus: 'approved' };
}
