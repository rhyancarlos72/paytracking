import { classifyGenericStatus, statusToken, type PaymentStatus } from '@pt/domain';
import type { GatewayAdapter, NormalizedProduct } from '../types.js';
import { amount, currencyOr, customerFrom, obj, pick, pickRaw, product, safeEqual, toDate, trackingFrom } from '../util.js';

/**
 * GG Checkout — webhooks de origem "Checkout" (docs.ggcheckout.com → Integrações → Webhooks → Estrutura do payload).
 * O Secret do webhook chega em `Authorization: Bearer <secret>` e em `x-secret: <secret>`.
 * Valores em REAIS (`payment.amount: 97.00`); `payment.id` é o mesmo do Pix gerado ao Pix pago.
 */
const EVENTS: Record<string, PaymentStatus | 'ignore'> = {
  'pix.generated': 'pending', 'pix.paid': 'approved', 'pix.expired': 'canceled', 'pix.failed': 'failed', 'pix.refunded': 'refunded',
  'card.generated': 'pending', 'card.pending': 'pending', 'card.paid': 'approved', 'card.failed': 'failed',
  'card.expired': 'canceled', 'card.refunded': 'refunded', 'card.charged_back': 'chargeback',
  'subscription.renewed': 'approved',
  // não são pagamentos: assinatura atrasada/cancelada não estorna o que já foi pago
  'subscription.past_due': 'ignore', 'subscription.canceled': 'ignore',
  'checkout.abandoned': 'ignore', 'quiz.completed': 'ignore', 'quiz.lead_captured': 'ignore',
};
const STATUS: Record<string, PaymentStatus> = { paid: 'approved', pending: 'pending', failed: 'failed', refunded: 'refunded', charged_back: 'chargeback' };

const eventOf = (p: Record<string, unknown>) => String(p.event ?? obj(p.payment).method ?? '').trim().toLowerCase();

export const ggcheckout: GatewayAdapter = {
  provider: 'ggcheckout',
  label: 'GG Checkout',
  authMethod: 'Secret do webhook (Authorization: Bearer / x-secret)',
  requiresSecret: true,
  configurableAmountUnit: false,
  verify(req, secret) {
    if (!secret) return { ok: false, method: 'bearer_secret', reason: 'secret_not_configured' };
    const auth = req.headers.authorization?.trim();
    const provided = req.headers['x-secret']?.trim() || (auth && /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '') : '');
    if (!provided) return { ok: false, method: 'bearer_secret', reason: 'missing_secret_header' };
    return { ok: safeEqual(secret, provided), method: 'bearer_secret', reason: 'secret_mismatch' };
  },
  // o aviso de teste da GG passa pela verificação do Secret (e é ignorado no normalize), para o painel
  // da GG só criar o webhook quando a URL e o Secret estiverem certos
  isTestPing: () => false,
  normalize(p, opts) {
    const gatewayEvent = eventOf(p);
    const pay = obj(p.payment);
    const customer = obj(p.customer);
    if (gatewayEvent === 'pix.generated' && pick(customer, ['name']) === 'Cliente Teste') {
      return { kind: 'ignored', provider: 'ggcheckout', reason: 'test_ping', gatewayEvent };
    }
    const mapped = EVENTS[gatewayEvent];
    if (mapped === 'ignore') return { kind: 'ignored', provider: 'ggcheckout', reason: 'not_a_payment_event', gatewayEvent };
    const status = mapped ?? STATUS[statusToken(pay.status)] ?? classifyGenericStatus(pay.status);
    const transactionId = pick(pay, ['id']) ?? pick(p, ['orderId', 'order_id', 'id']);
    if (!transactionId) return { kind: 'ignored', provider: 'ggcheckout', reason: 'missing_transaction_id', gatewayEvent };
    if (!status) return { kind: 'ignored', provider: 'ggcheckout', reason: 'unknown_status', gatewayEvent, transactionId };
    const currency = currencyOr(pay.currency ?? p.currency, opts.defaultCurrency);
    const value = amount(pickRaw(pay, ['amount', 'value', 'total']), currency, 'major');
    const list = (Array.isArray(p.products) && p.products.length ? p.products : [p.product]).map(obj).filter((x) => Object.keys(x).length);
    // a GG não manda o preço de cada item: com um item só, o preço é o total
    const products: NormalizedProduct[] = list.map((x) => product(x, currency, 'major', list.length === 1 ? value : null));
    const ip = pick(customer, ['ip']) ?? pick(p, ['customerIp', 'customer_ip']);
    const tracking = trackingFrom(p, obj(p.utm), obj(p.utms), obj(p.tracking));
    if (ip && !tracking.clientIp) tracking.clientIp = ip;
    return {
      kind: 'payment', provider: 'ggcheckout', sourceEventId: null, transactionId, status, gatewayEvent,
      amountMinor: value, currency,
      occurredAt: toDate(pay.paidAt ?? pay.paid_at ?? p.createdAt),
      customer: customerFrom(customer),
      products,
      tracking,
    };
  },
};
