import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  barbershops,
  subscriptionPayments,
} from '../../db/schema.ts';
import { getEnvConfig } from '../../config/env.ts';
import { logStructured } from '../../lib/logger.ts';
import { validateMercadoPagoPaymentMatch } from '../../utils/mercadopago.ts';
import type { BarbershopEntity, DatabaseContext } from '../interfaces/repositories.ts';
import { getHomologFirestoreDriver } from '../providers/firestore/client.ts';
import { processMercadoPagoWebhookFirestoreAtomic } from '../transactions/commissionAndWebhookTransaction.ts';

export const PLAN_PRICES_CENTS: Record<'monthly' | 'annual', number> = {
  monthly: 8900,
  annual: 89000,
};

export async function createSubscriptionCheckoutOp(
  ctx: DatabaseContext,
  params: {
    shop: BarbershopEntity;
    userEmail: string;
    plan: 'monthly' | 'annual';
    appBaseUrl: string;
    correlationId?: string;
  },
): Promise<
  | {
      status: 200;
      body: {
        configured: boolean;
        paymentId: number;
        checkoutUrl?: string;
        status: string;
        reused?: boolean;
        message?: string;
      };
    }
  | { status: 403 | 502 | 503; error: string }
> {
  const { shop, userEmail, plan, appBaseUrl, correlationId } = params;
  if (shop.isSandbox) {
    return {
      status: 403,
      error: 'Cobranças reais estão bloqueadas no ambiente Sandbox isolado.',
    };
  }

  const cfg = getEnvConfig();
  if (cfg.isProduction && cfg.mercadoPago.accessTokenConfigured && !cfg.mercadoPago.webhookSecretConfigured) {
    logStructured({
      level: 'critical',
      category: 'webhook',
      correlationId,
      route: '/api/subscription/checkout',
      method: 'POST',
      message: 'Checkout bloqueado: MERCADOPAGO_WEBHOOK_SECRET ausente em produção',
      barbershopId: shop.id,
      persist: true,
    });
    return {
      status: 503,
      error: 'Configuração de cobrança incompleta no servidor (segredo de webhook ausente).',
    };
  }

  const amountCents = PLAN_PRICES_CENTS[plan];
  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);

  if (ctx.provider === 'postgres') {
    const recent = await db
      .select()
      .from(subscriptionPayments)
      .where(
        and(
          eq(subscriptionPayments.barbershopId, shop.id),
          eq(subscriptionPayments.plan, plan),
          eq(subscriptionPayments.status, 'pending'),
        ),
      )
      .orderBy(desc(subscriptionPayments.createdAt))
      .limit(1);

    if (recent[0] && recent[0].createdAt > fiveMinAgo && recent[0].checkoutUrl) {
      return {
        status: 200,
        body: {
          configured: true,
          checkoutUrl: recent[0].checkoutUrl,
          paymentId: recent[0].id,
          status: 'pending',
          reused: true,
        },
      };
    }
  } else {
    const existingList = await ctx.subscriptions.listPaymentsByShop(shop.id);
    const recentPending = existingList.find(
      (p) => p.plan === plan && p.status === 'pending' && p.createdAt > fiveMinAgo && p.checkoutUrl,
    );
    if (recentPending) {
      return {
        status: 200,
        body: {
          configured: true,
          checkoutUrl: recentPending.checkoutUrl!,
          paymentId: recentPending.id,
          status: 'pending',
          reused: true,
        },
      };
    }
  }

  const idempotencyKey = `ibarbear-${shop.id}-${plan}-${crypto.randomUUID()}`;
  const payment =
    ctx.provider === 'postgres'
      ? (
          await db
            .insert(subscriptionPayments)
            .values({
              barbershopId: shop.id,
              plan,
              amountCents,
              status: 'pending',
              paymentMethod: 'mercadopago',
              idempotencyKey,
            })
            .returning()
        )[0]
      : await ctx.subscriptions.createPaymentIntent({
          barbershopId: shop.id,
          plan,
          amountCents,
          status: 'pending',
          mpPreferenceId: null,
          mpPaymentId: null,
          checkoutUrl: null,
          paymentMethod: 'mercadopago',
          idempotencyKey,
          periodStart: null,
          periodEnd: null,
          paidAt: null,
        });

  const mpToken = cfg.mercadoPago.accessToken;
  if (!mpToken) {
    return {
      status: 200,
      body: {
        configured: false,
        paymentId: payment.id,
        status: 'pending',
        message:
          'Intenção de cobrança registrada como pendente. Configure MERCADOPAGO_ACCESS_TOKEN e MERCADOPAGO_WEBHOOK_SECRET nos segredos do ambiente para liberar o checkout oficial e a ativação automática via webhook.',
      },
    };
  }

  const cleanBaseUrl = (cfg.appUrl || appBaseUrl).replace(/\/$/, '');
  const mpResponse = await fetch('https://api.mercadopago.com/checkout/preferences', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${mpToken}`,
      'Content-Type': 'application/json',
      'X-Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      items: [
        {
          id: `ibarbear-${plan}`,
          title:
            plan === 'annual'
              ? 'IBarbear Profissional — Plano Anual'
              : 'IBarbear Profissional — Plano Mensal',
          quantity: 1,
          currency_id: 'BRL',
          unit_price: amountCents / 100,
        },
      ],
      payer: { email: userEmail },
      external_reference: String(payment.id),
      notification_url: `${cleanBaseUrl}/api/webhooks/mercadopago`,
      back_urls: {
        success: `${cleanBaseUrl}/app?module=assinatura&payment=return`,
        pending: `${cleanBaseUrl}/app?module=assinatura&payment=pending`,
        failure: `${cleanBaseUrl}/app?module=assinatura&payment=failure`,
      },
      auto_return: 'approved',
    }),
  });

  const mpData = (await mpResponse.json()) as {
    id?: string;
    init_point?: string;
    sandbox_init_point?: string;
  };
  if (!mpResponse.ok || (!mpData.init_point && !mpData.sandbox_init_point)) {
    logStructured({
      level: 'error',
      category: 'integration',
      correlationId,
      route: '/api/subscription/checkout',
      method: 'POST',
      statusCode: 502,
      message: 'Mercado Pago retornou erro ao criar preferência de checkout',
      details: { status: mpResponse.status },
      barbershopId: shop.id,
      persist: true,
    });
    return { status: 502, error: 'Não foi possível gerar o checkout no Mercado Pago.' };
  }

  const checkoutUrl = mpData.init_point || mpData.sandbox_init_point!;
  if (ctx.provider === 'postgres') {
    await db
      .update(subscriptionPayments)
      .set({ mpPreferenceId: mpData.id ?? null, checkoutUrl })
      .where(eq(subscriptionPayments.id, payment.id));
  } else {
    await ctx.subscriptions.updatePayment(payment.id, {
      mpPreferenceId: mpData.id ?? null,
      checkoutUrl,
    });
  }

  return {
    status: 200,
    body: {
      configured: true,
      paymentId: payment.id,
      checkoutUrl,
      status: 'pending',
    },
  };
}

export async function processMercadoPagoWebhookOp(
  ctx: DatabaseContext,
  params: {
    mpPayment: {
      id: number | string;
      status: string;
      currency_id?: string;
      collector_id?: number | string;
      payment_type_id?: string;
      external_reference?: string;
      transaction_amount?: number;
    };
    correlationId?: string;
  },
): Promise<{ processed: boolean }> {
  const { mpPayment, correlationId } = params;
  const cfg = getEnvConfig();
  const localId = Number(mpPayment.external_reference);
  if (!Number.isInteger(localId) || localId <= 0) {
    return { processed: false };
  }

  if (ctx.provider === 'postgres') {
    await db.transaction(async (tx) => {
      const [record] = await tx
        .select()
        .from(subscriptionPayments)
        .where(eq(subscriptionPayments.id, localId))
        .for('update')
        .limit(1);
      if (!record) return;

      const match = validateMercadoPagoPaymentMatch({
        paymentStatus: mpPayment.status,
        currencyId: mpPayment.currency_id,
        transactionAmount: mpPayment.transaction_amount,
        collectorId: mpPayment.collector_id,
        expectedAmountCents: record.amountCents,
        expectedCurrency: 'BRL',
        expectedCollectorId: cfg.mercadoPago.collectorId || undefined,
        currentLocalStatus: record.status,
      });

      if (!match.allowed) {
        if (match.reason !== 'already_approved_idempotent') {
          logStructured({
            level: 'critical',
            category: 'webhook',
            correlationId,
            route: '/api/webhooks/mercadopago',
            message: `Divergência detectada em pagamento Mercado Pago #${mpPayment.id}: ${match.reason}`,
            details: { paymentId: record.id, mpPaymentId: String(mpPayment.id), reason: match.reason },
            barbershopId: record.barbershopId,
            persist: true,
          });
        }
        return;
      }

      const now = new Date();
      const durationDays = record.plan === 'annual' ? 365 : 30;

      if (match.nextStatus === 'approved') {
        const [shop] = await tx
          .select()
          .from(barbershops)
          .where(eq(barbershops.id, record.barbershopId))
          .for('update')
          .limit(1);
        if (!shop) return;

        const baseStart =
          shop.subscriptionExpiresAt.getTime() > now.getTime() ? shop.subscriptionExpiresAt : now;
        const periodEnd = new Date(baseStart.getTime() + durationDays * 86400000);

        await tx
          .update(subscriptionPayments)
          .set({
            status: 'approved',
            mpPaymentId: String(mpPayment.id),
            paymentMethod: mpPayment.payment_type_id || 'mercadopago',
            paidAt: now,
            periodStart: baseStart,
            periodEnd,
          })
          .where(eq(subscriptionPayments.id, record.id));

        await tx
          .update(barbershops)
          .set({
            plan: record.plan,
            subscriptionStatus: 'active',
            subscriptionExpiresAt: periodEnd,
            updatedAt: now,
          })
          .where(eq(barbershops.id, shop.id));

        await tx.insert(auditLogs).values({
          barbershopId: shop.id,
          actorName: 'Webhook Mercado Pago',
          actorRole: 'system',
          module: 'assinatura',
          action: 'subscription.webhook_approved',
          entityType: 'subscription_payment',
          entityId: String(record.id),
          afterJson: {
            mpPaymentId: String(mpPayment.id),
            plan: record.plan,
            amountCents: record.amountCents,
            periodEnd: periodEnd.toISOString(),
          },
        });
      } else {
        await tx
          .update(subscriptionPayments)
          .set({
            status: match.nextStatus,
            mpPaymentId: String(mpPayment.id),
          })
          .where(eq(subscriptionPayments.id, record.id));
      }
    });
    return { processed: true };
  }

  const record = await ctx.subscriptions.findPaymentById(localId);
  if (!record) return { processed: false };

  const match = validateMercadoPagoPaymentMatch({
    paymentStatus: mpPayment.status,
    currencyId: mpPayment.currency_id,
    transactionAmount: mpPayment.transaction_amount,
    collectorId: mpPayment.collector_id,
    expectedAmountCents: record.amountCents,
    expectedCurrency: 'BRL',
    expectedCollectorId: cfg.mercadoPago.collectorId || undefined,
    currentLocalStatus: record.status,
  });

  if (!match.allowed) {
    if (match.reason !== 'already_approved_idempotent') {
      logStructured({
        level: 'critical',
        category: 'webhook',
        correlationId,
        route: '/api/webhooks/mercadopago',
        message: `Divergência detectada em pagamento Mercado Pago #${mpPayment.id}: ${match.reason}`,
        details: { paymentId: record.id, mpPaymentId: String(mpPayment.id), reason: match.reason },
        barbershopId: record.barbershopId,
        persist: true,
      });
    }
    return { processed: true };
  }

  const driver = ctx.firestoreDriver ?? getHomologFirestoreDriver();
  await processMercadoPagoWebhookFirestoreAtomic(driver, {
    barbershopId: record.barbershopId,
    subscriptionPaymentId: record.id,
    mpPaymentId: String(mpPayment.id),
    providerStatus: match.nextStatus,
  });
  return { processed: true };
}
