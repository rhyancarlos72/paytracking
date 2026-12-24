import { formatMoney, localDate, parseAmount, reportWindow } from '@pt/domain';
import type { OrgSummary } from '../auth/service.js';
import { planState } from '../auth/service.js';
import { raiseAlert, resolveAlert } from '../capi/outbox.js';
import type { Ctx } from '../context.js';
import { accountDaily, accountFunds, adAccounts, getConnection, handleMetaError } from '../meta/service.js';
import { warmCampaigns } from '../meta/warm.js';
import { windowKpis } from '../reports/dashboard.js';
import { sendPushToOrg, type PushPayload } from './push.js';

/**
 * Avisos automáticos (Configurações → Notificações → Avisos automáticos):
 *  - resultado do dia às 12h (parcial) e às 22h (fechamento), no fuso da conta;
 *  - saldo da conta de anúncios pré-paga abaixo do valor escolhido (padrão 50).
 * Os números são os mesmos do Resumo (ROI aqui = ROAS do painel: receita ÷ gasto).
 */
export type Slot = 'midday' | 'night';
const SLOTS: Array<{ slot: Slot; hour: number }> = [{ slot: 'midday', hour: 12 }, { slot: 'night', hour: 22 }];
/** até este minuto espera a Meta responder; depois envia sem o gasto, dizendo isso */
const WAIT_META_UNTIL_MIN = 30;

const ORG_COLS = `o.id, o.name, o.reporting_currency, o.timezone, o.plan_status, o.plan_expires_at, o.goal_daily_minor, o.goal_monthly_minor, o.fee_estimate_bp`;
const toOrg = (r: any): OrgSummary => ({ ...r, reporting_currency: String(r.reporting_currency).trim(), fee_estimate_bp: Number(r.fee_estimate_bp ?? 0) });

function localTime(d: Date, timeZone: string) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const n = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
  return { hour: n('hour'), minute: n('minute') };
}

export interface DayResult {
  currency: string; sales: number; revenueMinor: bigint;
  /** null = sem Meta conectada, ou a Meta não respondeu (metaFailed) */
  spendMinor: bigint | null; profitMinor: bigint | null; roas: number | null; metaFailed: boolean;
}

/** Resultado de hoje, com o gasto buscado na hora (o cache da Meta pode ter horas e mostraria lucro a mais). */
export async function dayResult(ctx: Ctx, org: OrgSummary): Promise<DayResult> {
  const w = reportWindow('today', org.timezone, { now: ctx.now() });
  const conn = await getConnection(ctx, org.id);
  const connected = !!conn?.accountId;
  const spend = connected ? await accountDaily(ctx, org.id, w.since, w.until, true).catch(() => null) : null;
  const k = await windowKpis(ctx, org, w, {}, !!spend);
  const ok = 'spendMinor' in k.meta && k.meta.unconvertedDays === 0;
  return {
    currency: org.reporting_currency, sales: k.sales, revenueMinor: k.revenueMinor,
    spendMinor: ok ? (k.meta as { spendMinor: bigint }).spendMinor : null, profitMinor: ok ? k.profitMinor : null, roas: ok ? k.roas : null,
    metaFailed: connected && !ok,
  };
}

/** Texto do aviso. Só dá parabéns quando houve lucro; prejuízo aparece como prejuízo. */
export function reportTexts(slot: Slot, r: DayResult): { title: string; body: string } {
  const m = (v: bigint) => formatMoney(v, r.currency);
  const night = slot === 'night';
  const sales = `${r.sales} ${r.sales === 1 ? 'venda' : 'vendas'}`;
  if (r.profitMinor === null || r.spendMinor === null) {
    return {
      title: night ? `Hoje você faturou ${m(r.revenueMinor)}${r.sales ? ' 🎉' : ''}` : `Até agora você faturou ${m(r.revenueMinor)}`,
      body: sales + (r.metaFailed ? ' • Sem o lucro: a Meta não informou o gasto agora' : ''),
    };
  }
  const roi = r.roas === null ? '' : `ROI ${r.roas.toFixed(2).replace('.', ',')} • `;
  const body = `${roi}${sales} • Faturou ${m(r.revenueMinor)} • Gastou ${m(r.spendMinor)}`;
  if (r.profitMinor > 0n) return { title: night ? `Parabéns! Hoje você lucrou ${m(r.profitMinor)} 🎉` : `Lucro até agora: ${m(r.profitMinor)} 🚀`, body };
  if (r.profitMinor === 0n) return { title: night ? 'Hoje você empatou' : 'Até agora: no zero a zero', body };
  return { title: night ? `Hoje fechou com prejuízo de ${m(-r.profitMinor)}` : `Até agora: ${m(-r.profitMinor)} no negativo`, body };
}

export const reportPayload = (slot: Slot, r: DayResult, day: string): PushPayload =>
  ({ kind: 'report', ...reportTexts(slot, r), url: '/', tag: `report-${slot}-${day}`, ttlSeconds: 2 * 3600 });

/** Envia os resumos que venceram. Cada um sai uma vez por dia, mesmo com reinício ou dois processos. */
export async function runDayReports(ctx: Ctx): Promise<number> {
  const now = ctx.now();
  const rows = await ctx.db.query(
    `SELECT ${ORG_COLS}, o.notify_midday, o.notify_night, o.report_midday_on::text AS midday_on, o.report_night_on::text AS night_on
       FROM organizations o
      WHERE (o.notify_midday OR o.notify_night) AND EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.org_id = o.id)`,
  );
  let sent = 0;
  for (const row of rows.rows) {
    try {
      const { hour, minute } = localTime(now, row.timezone);
      const slot = SLOTS.find((s) => s.hour === hour)?.slot;
      const day = localDate(now, row.timezone);
      if (!slot || !row[`notify_${slot}`] || row[`${slot}_on`] === day) continue;
      const org = toOrg(row);
      if (planState(org, now).blocked) continue;
      const r = await dayResult(ctx, org);
      if (r.metaFailed && minute < WAIT_META_UNTIL_MIN) continue; // tenta de novo na próxima rodada
      const claim = await ctx.db.query(
        `UPDATE organizations SET report_${slot}_on = $2::date WHERE id = $1 AND notify_${slot} AND report_${slot}_on IS DISTINCT FROM $2::date`, [org.id, day]);
      if (!claim.rowCount) continue;
      if (!r.sales && !r.spendMinor) continue; // dia sem venda nem gasto: nada a contar
      sent += (await sendPushToOrg(ctx, org.id, reportPayload(slot, r, day))).sent;
    } catch (e) {
      ctx.log.warn({ err: String(e).slice(0, 200), orgId: row.id }, 'resumo do dia não enviado');
    }
  }
  return sent;
}

export const LOW_BALANCE_ALERT = 'ad_balance_low';

/**
 * Confere o saldo da conta de anúncios em uso. Avisa uma vez ao cair até o limite e outra se zerar;
 * só volta a avisar depois de uma recarga. Sem saldo informado pela Meta (cartão), não avisa.
 */
export async function runBalanceCheck(ctx: Ctx): Promise<number> {
  const rows = await ctx.db.query(
    `SELECT ${ORG_COLS}, o.notify_low_balance_at, o.low_balance_state, c.selected_ad_account_id AS account
       FROM organizations o JOIN meta_connections c ON c.org_id = o.id
      WHERE o.notify_low_balance AND c.status = 'active' AND c.selected_ad_account_id IS NOT NULL`,
  );
  let notices = 0;
  for (const row of rows.rows) {
    try {
      if (planState(toOrg(row), ctx.now()).blocked) continue;
      const conn = await getConnection(ctx, row.id);
      if (!conn) continue;
      const list = await adAccounts(ctx, row.id, conn).catch((e) => handleMetaError(ctx, row.id, e));
      const bare = (v: unknown) => String(v ?? '').replace(/^act_/, '');
      const acc = list.find((x) => bare(x.account_id) === bare(row.account));
      const funds = acc && accountFunds(acc);
      if (!funds?.prepaid || funds.balanceMinor === null) {
        // trocou para uma conta sem saldo a acompanhar (cartão): o alerta da anterior não vale mais
        if (acc && row.low_balance_state && !String(row.low_balance_state).startsWith(`${row.account}:`)) await resolveAlert(ctx.db, row.id, LOW_BALANCE_ALERT);
        continue;
      }
      const currency = String(acc.currency ?? 'BRL');
      const left = BigInt(funds.balanceMinor);
      const limit = parseAmount(String(row.notify_low_balance_at), currency, 'major') ?? 0n;
      const level = left <= 0n ? 'empty' : left <= limit ? 'low' : 'ok';
      const state = `${row.account}:${level}`;
      const prev: string | null = row.low_balance_state;
      if (prev === state) continue;
      const claim = await ctx.db.query(
        'UPDATE organizations SET low_balance_state = $2 WHERE id = $1 AND low_balance_state IS NOT DISTINCT FROM $3', [row.id, state, prev]);
      if (!claim.rowCount) continue;
      if (prev) await resolveAlert(ctx.db, row.id, LOW_BALANCE_ALERT); // recarregou, piorou ou trocou de conta: o alerta antigo sai
      if (level === 'ok') continue;
      // conta que já estava zerada quando começamos a olhar (parada há tempos): não incomoda
      if (level === 'empty' && !prev?.startsWith(`${row.account}:`)) continue;
      if (level === 'low' && prev === `${row.account}:empty`) continue; // recarga pequena: a pessoa acabou de mexer no saldo
      const amount = formatMoney(left, currency);
      const title = level === 'empty' ? 'O saldo dos anúncios acabou' : `Saldo dos anúncios acabando: ${amount} ⚠️`;
      const what = level === 'empty' ? 'Adicione saldo na Meta para os anúncios voltarem a rodar.' : 'Adicione saldo na Meta para os anúncios não pararem.';
      await raiseAlert(ctx.db, row.id, {
        kind: LOW_BALANCE_ALERT, severity: level === 'empty' ? 'critical' : 'warning', dedupKey: LOW_BALANCE_ALERT, title: title.replace(' ⚠️', ''), detail: what,
      });
      const push: PushPayload = { kind: 'alert', title, body: what, url: '/campanhas', tag: 'ad-balance' };
      await sendPushToOrg(ctx, row.id, { ...push, body: `${String(acc.name ?? 'Conta de anúncios')}: ${what.charAt(0).toLowerCase()}${what.slice(1)}` }, push); // modo privado: sem o nome da conta
      notices++;
    } catch (e) {
      ctx.log.warn({ err: String(e).slice(0, 200), orgId: row.id }, 'saldo da conta de anúncios não conferido');
    }
  }
  return notices;
}

const TICK_MS = 15 * 60_000;
/**
 * Relógio próprio, alinhado aos quartos de hora (o worker de envios pode dormir 10 min): 12h e 22h
 * caem em quartos de hora em qualquer fuso. Saldo: conferido a cada 30 min.
 */
export function startAutoNotices(ctx: Ctx) {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  let lastBalance = 0;
  const tick = async () => {
    const n = await runDayReports(ctx).catch((e) => { ctx.log.warn({ err: String(e) }, 'resumos do dia falharam'); return 0; });
    if (n) ctx.log.info({ n }, 'resumos do dia enviados');
    if (Date.now() - lastBalance > 29 * 60_000) {
      lastBalance = Date.now();
      const b = await runBalanceCheck(ctx).catch((e) => { ctx.log.warn({ err: String(e) }, 'conferência de saldo falhou'); return 0; });
      if (b) ctx.log.info({ n: b }, 'avisos de saldo baixo');
    }
    await warmCampaigns(ctx).catch((e) => ctx.log.warn({ err: String(e) }, 'preparo das campanhas falhou'));
  };
  const schedule = (ms: number) => {
    timer = setTimeout(() => { running = tick().finally(() => { if (!stopped) schedule(TICK_MS - (Date.now() % TICK_MS) + 1000); }); }, ms);
  };
  schedule(20_000); // logo após subir: recupera um horário perdido durante um reinício
  return { stop: async () => { stopped = true; clearTimeout(timer); await running; } };
}
