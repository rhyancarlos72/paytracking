import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Briefcase, CalendarDays, CalendarRange, CheckCircle2, Timer, Image as ImageIcon, Info, Megaphone, PieChart as PieIcon, Radio, Receipt, RotateCcw, ShoppingCart, Target, TrendingUp, Trophy, Zap } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Donut, HourlyBars, RevenueChart, Sparkline } from '../components/charts';
import { PeriodPicker, usePeriod } from '../components/period';
import { PageHeader } from '../components/shell';
import { ProfitStoryModal } from '../components/profit-story';
import { Avatar, Badge, Button, Callout, Card, ErrorState, ProgressRing, Select, Skeleton, STATUS_TONE, useCountUp } from '../components/ui';
import { get, qs } from '../lib/api';
import { delta, int, minorToNumber, money, pct, PROVIDER_LABEL, ratio, relative, STATUS_LABEL } from '../lib/format';
import { useSession } from '../lib/session';
import { mask, Name, useNamesHidden } from '../lib/privacy';

interface Kpis {
  sales: number; revenueMinor: string; refunds: { count: number; amountMinor: string };
  pending: { count: number; amountMinor: string | null; currency: string | null };
  paymentsCreated: number; approvalRate: number | null; unconvertedSales: number; averageTicketMinor: string | null;
  meta: { connected: boolean; spendMinor?: string; purchases?: number; revenueMinor?: string; unconvertedDays?: number };
  cpaMinor: string | null; roas: number | null; profitMinor: string | null; conversionRate: number | null;
  funnel: { linkClicks: number | null; landingPageViews: number | null; pageViews: number; initiateCheckouts: number; sales: number };
  series: Array<{ day: string; sales: number; revenueMinor: string; refundsMinor: string; spendMinor: string | null }>;
  hourly?: Array<{ hour: number; sales: number; revenueMinor: string }>;
  byProvider?: Array<{ provider: string; sales: number; revenueMinor: string }>;
}
interface Dashboard {
  reportingCurrency: string; current: Kpis; previous: Kpis;
  goals: { daily: { goalMinor: string; achievedMinor: string }; monthly: { goalMinor: string; achievedMinor: string } };
  events: { received: number; capi: Record<string, number> }; openAlerts: number;
}
interface Totals { sales: number; revenueMinor: string; netRevenueMinor: string; netReportedSales: number; spendMinor: string | null; profitMinor: string | null; roas: number | null }
interface Business {
  metaConnected: boolean;
  feeEstimatePct: number;
  day: { since: string; until: string; current: Totals; previous: Totals; series: Kpis['series'] };
  week: { since: string; until: string; current: Totals; previous: Totals; series: Kpis['series'] };
  month: { since: string; until: string; current: Totals; previous: Totals; series: Kpis['series'] };
  lastMonth: { since: string; until: string; total: Totals };
}
interface RecentPayment { id: string; provider: string; transaction_id: string; status: string; amount_minor: string | null; currency: string | null; utm_campaign: string | null; created_at: string; approved_at: string | null }

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Boa madrugada' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}

function Delta({ cur, prev, invert }: { cur: number; prev: number; invert?: boolean }) {
  const d = delta(cur, prev);
  if (d === null || d === 0) return <span className="text-xs text-muted">{d === 0 ? 'estável vs. anterior' : 'sem base anterior'}</span>;
  const good = invert ? d < 0 : d > 0;
  return (
    <span className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', good ? 'bg-ok/10 text-ok ring-ok/20' : 'bg-err/10 text-err ring-err/20')}>
      {d > 0 ? <ArrowUpRight className="h-3.5 w-3.5" aria-hidden /> : <ArrowDownRight className="h-3.5 w-3.5" aria-hidden />}
      {pct(Math.abs(d))}<span className="sr-only">{d > 0 ? 'de aumento' : 'de queda'} em relação ao período anterior</span>
    </span>
  );
}

/** Valor em dinheiro que conta até o total (o texto final é exato). */
function AnimatedMoney({ minor, currency, className }: { minor: string; currency: string; className?: string }) {
  const v = useCountUp(Number(minor));
  return <span className={clsx('num', className)}>{money(String(Math.round(v)), currency)}</span>;
}

function Help({ text }: { text: string }) {
  return <span title={text} className="cursor-help text-subtle transition hover:text-muted"><Info className="h-3.5 w-3.5" aria-label={text} /></span>;
}

const KPI_TONE = {
  ok: { tile: 'bg-emerald-500/10 text-emerald-500 dark:text-emerald-400', bar: 'bg-emerald-500' },
  warn: { tile: 'bg-amber-500/10 text-amber-600 dark:text-amber-400', bar: 'bg-amber-500' },
  info: { tile: 'bg-blue-500/10 text-blue-600 dark:text-blue-400', bar: 'bg-blue-500' },
  err: { tile: 'bg-rose-500/10 text-rose-600 dark:text-rose-400', bar: 'bg-rose-500' },
  primary: { tile: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400', bar: 'bg-cyan-500' },
  violet: { tile: 'bg-violet-500/10 text-violet-600 dark:text-violet-400', bar: 'bg-violet-500' },
};

function Kpi({ label, value, help, sub, meter, icon, tone = 'info' }: { label: string; value: ReactNode; help?: string; sub?: ReactNode; meter?: number; icon: ReactNode; tone?: keyof typeof KPI_TONE }) {
  const t = KPI_TONE[tone];
  return (
    <div className="card card-interactive flex flex-col p-5">
      <div className="flex items-center gap-3">
        <span className={clsx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl [&>svg]:h-5 [&>svg]:w-5', t.tile)} aria-hidden>{icon}</span>
        <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-muted">{label}{help && <Help text={help} />}</div>
      </div>
      <div className="num mt-4 font-display text-[30px] font-bold leading-none tracking-[-0.02em]">{value}</div>
      {sub && <div className="mt-2 flex min-h-[20px] flex-wrap items-center gap-2 text-[13px] text-muted">{sub}</div>}
      {meter !== undefined && (
        <div className="mt-auto pt-4"><div className="meter" aria-hidden><span className={t.bar} style={{ width: `${Math.max(2, Math.min(1, meter) * 100)}%` }} /></div></div>
      )}
    </div>
  );
}

const peakHour = (h: NonNullable<Kpis['hourly']>) => h.reduce((best, x) => (x.sales > h[best]!.sales ? x.hour : best), 0);

function HeroDelta({ cur, prev }: { cur: number; prev: number }) {
  if (cur === 0 && prev === 0) return null; // sem vendas nos dois períodos: "+0,0%" só confunde
  const d = delta(cur, prev);
  if (d === null) return <span className="hero-chip">sem base anterior</span>;
  return (
    <span className="hero-chip">
      {d >= 0 ? <ArrowUpRight className="h-3.5 w-3.5" aria-hidden /> : <ArrowDownRight className="h-3.5 w-3.5" aria-hidden />}
      {d >= 0 ? '+' : '−'}{pct(Math.abs(d))} vs. anterior
    </span>
  );
}

/** Tendência no rodapé do cartão azul: receita por dia, ou acumulada por hora quando o período é um dia. */
function HeroSpark({ c, cur }: { c: Kpis; cur: string }) {
  let acc = 0;
  const values = c.series.length > 1
    ? c.series.map((x) => minorToNumber(x.revenueMinor, cur))
    : (c.hourly ?? []).map((x) => (acc += minorToNumber(x.revenueMinor, cur)));
  if (values.length < 2 || values.every((v) => v === 0)) return null;
  return <Sparkline values={values} height={88} color="#a5d8ff" className="relative w-full shrink-0 sm:w-[38%] sm:max-w-[300px]" />;
}

interface Onboarding { pixel: boolean; script: boolean; gateway_created: boolean; gateway: boolean; meta: boolean; sale: boolean }

/** Primeiros passos do cliente novo: some sozinho quando os 4 passos estão feitos (ou quando a pessoa fecha). */
function GettingStarted() {
  const KEY = 'pt_onboarding_hidden';
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } });
  const q = useQuery<Onboarding>({ queryKey: ['onboarding'], queryFn: ({ signal }) => get('/v1/onboarding', signal), refetchInterval: 30_000, enabled: !hidden });
  if (hidden || !q.data) return null;
  const o = q.data;
  const steps = [
    { done: o.pixel, title: 'Cadastre seu pixel', text: 'O ID do Pixel da Meta e o token da Conversions API.', to: '/pixels', cta: 'Cadastrar pixel' },
    { done: o.script, title: 'Instale o script na página de vendas', text: 'Copie o código em Pixels e cole no topo do <head> da página. Fica pronto quando chegar a primeira visita.', to: '/pixels', cta: 'Ver o script' },
    { done: o.gateway, title: 'Conecte seu gateway', text: o.gateway_created ? 'Webhook criado — falta chegar o primeiro aviso do gateway (faça uma venda de teste ou use o "testar" do gateway).' : 'Hotmart, Kiwify, Cakto, Kirvano ou checkout próprio: cole a URL do webhook no gateway.', to: '/integracoes', cta: o.gateway_created ? 'Ver integração' : 'Conectar gateway' },
    { done: o.meta, title: 'Conecte o Meta Ads', text: 'Para ver gasto, ROAS e lucro por campanha.', to: '/integracoes/meta', cta: 'Conectar Meta Ads' },
  ];
  const doneCount = steps.filter((x) => x.done).length;
  if (doneCount === steps.length) return null;
  const next = steps.findIndex((x) => !x.done);
  return (
    <section className="card relative overflow-hidden p-5 sm:p-6" aria-labelledby="gs-title">
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-primary/[0.10] via-transparent to-transparent" aria-hidden />
      <div className="relative">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="gs-title" className="text-lg font-semibold">Primeiros passos</h2>
            <p className="text-[13px] text-muted">{doneCount} de {steps.length} concluídos — com tudo pronto, cada venda aparece aqui com a campanha que trouxe.</p>
          </div>
          <button type="button" className="text-xs font-medium text-muted hover:text-fg" onClick={() => { try { localStorage.setItem(KEY, '1'); } catch { /* */ } setHidden(true); }}>Ocultar</button>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${(doneCount / steps.length) * 100}%` }} /></div>
        <ol className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {steps.map((st, i) => (
            <li key={st.title} className={clsx('flex flex-col rounded-xl p-4 ring-1 ring-inset', st.done ? 'bg-ok/[0.06] ring-ok/20' : i === next ? 'bg-primary/[0.07] ring-primary/30' : 'bg-surface-2/40 ring-border')}>
              <p className="flex items-center gap-2 text-sm font-semibold">
                {st.done
                  ? <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" aria-label="concluído" />
                  : <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-bold" aria-hidden>{i + 1}</span>}
                {st.title}
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-muted">{st.text}</p>
              {!st.done && (
                <Link to={st.to} className={clsx('mt-auto inline-flex items-center gap-1 pt-3 text-[13px] font-semibold', i === next ? 'text-primary' : 'text-muted hover:text-fg')}>
                  {st.cta} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              )}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** Gastos com anúncios no período do filtro, ao lado do faturamento. */
function AdSpendCard({ c, p, cur, periodLabel, filtered }: { c: Kpis; p: Kpis; cur: string; periodLabel: string; filtered: boolean }) {
  const head = (
    <h2 id="ads-title" className="flex items-center gap-2.5 text-[15px] font-semibold text-violet-600 dark:text-violet-300">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/15 ring-1 ring-inset ring-violet-400/30" aria-hidden><Megaphone className="h-4 w-4" /></span>
      Gastos com Ads · {periodLabel.toLowerCase()}
    </h2>
  );
  const shell = 'card relative flex flex-col overflow-hidden p-6 lg:p-7';
  const glow = <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-violet-500/[0.12] via-transparent to-fuchsia-500/[0.06]" aria-hidden />;
  if (!c.meta.connected) {
    return (
      <section className={shell} aria-labelledby="ads-title">
        {glow}
        <div className="relative flex h-full flex-col">
          {head}
          {filtered ? (
            <p className="mt-4 text-[13px] text-muted">O gasto é da conta de anúncios inteira. Volte para <strong className="text-fg">Todas as origens</strong> e <strong className="text-fg">Todos os pixels</strong> para ver o investimento e o lucro.</p>
          ) : (
            <>
              <p className="mt-4 text-[13px] text-muted">Conecte o Meta Ads para ver quanto foi investido, o ROAS e o lucro ao lado do faturamento.</p>
              <Link to="/integracoes/meta" className="mt-auto inline-flex items-center gap-1 pt-5 text-sm font-semibold text-violet-600 hover:underline dark:text-violet-300">Conectar Meta Ads <ArrowRight className="h-4 w-4" aria-hidden /></Link>
            </>
          )}
        </div>
      </section>
    );
  }
  const profit = c.profitMinor !== null ? Number(c.profitMinor) : null;
  return (
    <section className={shell} aria-labelledby="ads-title">
      {glow}
      <div className="relative flex h-full flex-col">
        <div className="flex items-center justify-between gap-3">
          {head}
          <Delta cur={Number(c.meta.spendMinor ?? 0)} prev={Number(p.meta.spendMinor ?? 0)} invert />
        </div>
        <p className="num mt-4 font-display text-[34px] font-bold leading-none tracking-[-0.02em]">
          <AnimatedMoney minor={c.meta.spendMinor ?? '0'} currency={cur} />
        </p>
        <div className="mt-4 flex flex-wrap gap-2 text-[13px]">
          <span className="rounded-full bg-surface-2 px-2.5 py-1 ring-1 ring-inset ring-border"><span className="text-muted">ROAS</span> <span className="num font-semibold">{ratio(c.roas)}</span></span>
          <span className="rounded-full bg-surface-2 px-2.5 py-1 ring-1 ring-inset ring-border"><span className="text-muted">CPA</span> <span className="num font-semibold">{c.cpaMinor ? money(c.cpaMinor, cur) : '—'}</span></span>
        </div>
        {profit !== null && (
          <div className="mt-auto pt-5">
            <div className={clsx('flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-sm ring-1 ring-inset', profit >= 0 ? 'bg-ok/10 ring-ok/20' : 'bg-err/10 ring-err/20')}>
              <span className="text-muted">Lucro (líquido − ads)</span>
              <span className={clsx('num font-bold', profit >= 0 ? 'text-ok' : 'text-err')}>{money(c.profitMinor!, cur)}</span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

const ddmm = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthName = (ymd: string) => MONTHS[Number(ymd.slice(5, 7)) - 1] ?? '';

/** Resultado da empresa: semana e mês correntes — faturamento, investimento em ads e lucro (independe dos filtros). */
function BusinessResult({ cur }: { cur: string }) {
  const [story, setStory] = useState(false);
  const q = useQuery<Business>({
    queryKey: ['business'],
    queryFn: ({ signal }) => get('/v1/reports/business', signal),
    refetchInterval: 120_000,
  });
  if (q.isError) return null;
  if (!q.data) return <div className="grid gap-6 xl:grid-cols-3"><Skeleton className="h-[260px]" /><Skeleton className="h-[260px]" /><Skeleton className="h-[260px]" /></div>;
  const b = q.data;
  return (
    <section aria-labelledby="biz-title">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="biz-title" className="flex items-center gap-2 text-lg font-semibold"><Briefcase className="h-5 w-5 text-primary" aria-hidden />Resultado da empresa</h2>
          <p className="text-[13px] text-muted">Quanto entrou, quanto ficou com você depois das taxas e comissões, quanto foi para anúncios e o lucro — todas as origens e pixels.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/configuracoes" className="text-xs font-medium text-muted hover:text-fg">Taxa estimada: {String(b.feeEstimatePct).replace('.', ',')}% · ajustar</Link>
          <Button size="sm" icon={<ImageIcon className="h-4 w-4" />} onClick={() => setStory(true)}>Story do mês</Button>
        </div>
      </div>
      <ProfitStoryModal open={story} onClose={() => setStory(false)} />
      <div className="grid gap-6 xl:grid-cols-3">
        <ResultCard title="Hoje" icon={<CalendarDays />} range={ddmm(b.day.since)} compareLabel="ontem (dia inteiro)"
          cur={cur} meta={b.metaConnected} t={b.day.current} prev={b.day.previous} series={b.day.series} feePct={b.feeEstimatePct} />
        <ResultCard title="Esta semana" icon={<CalendarDays />} range={`${ddmm(b.week.since)} a ${ddmm(b.week.until)}`} compareLabel="mesmos dias da semana passada"
          cur={cur} meta={b.metaConnected} t={b.week.current} prev={b.week.previous} series={b.week.series} feePct={b.feeEstimatePct} />
        <ResultCard title={`Mês de ${monthName(b.month.since)}`} icon={<CalendarRange />} range={`${ddmm(b.month.since)} a ${ddmm(b.month.until)}`} compareLabel={`dias 1 a ${Number(b.month.until.slice(8))} de ${monthName(b.lastMonth.since)}`}
          cur={cur} meta={b.metaConnected} t={b.month.current} prev={b.month.previous} series={b.month.series} feePct={b.feeEstimatePct}
          footer={<>
            <span className="text-muted">{monthName(b.lastMonth.since).replace(/^./, (x) => x.toUpperCase())} fechado:</span>
            <span>faturou <strong className="num text-fg">{money(b.lastMonth.total.revenueMinor, cur)}</strong></span>
            <span>· líquido <strong className="num text-fg">{money(b.lastMonth.total.netRevenueMinor, cur)}</strong></span>
            {b.lastMonth.total.spendMinor !== null && <span>· ads <strong className="num text-fg">{money(b.lastMonth.total.spendMinor, cur)}</strong></span>}
            {b.lastMonth.total.profitMinor !== null && <span>· lucro <strong className={clsx('num', Number(b.lastMonth.total.profitMinor) >= 0 ? 'text-ok' : 'text-err')}>{money(b.lastMonth.total.profitMinor, cur)}</strong></span>}
          </>} />
      </div>
    </section>
  );
}

function ResultCard({ title, icon, range, compareLabel, cur, meta, t, prev, series, footer, feePct }: {
  title: string; icon: ReactNode; range: string; compareLabel: string; cur: string; meta: boolean; t: Totals; prev: Totals; series: Kpis['series']; footer?: ReactNode; feePct: number;
}) {
  const profit = t.profitMinor !== null ? Number(t.profitMinor) : null;
  const margin = profit !== null && Number(t.revenueMinor) > 0 ? profit / Number(t.revenueMinor) : null;
  let acc = 0;
  const cumulative = series.map((x) => (acc += minorToNumber((x as { netMinor?: string }).netMinor ?? x.revenueMinor, cur) - (x.spendMinor ? minorToNumber(x.spendMinor, cur) : 0)));
  const fees = Number(t.revenueMinor) - Number(t.netRevenueMinor);
  const netSub = t.sales === 0 ? 'sem vendas'
    : t.netReportedSales === t.sales ? 'informado pelo gateway'
    : t.netReportedSales > 0 ? `${int(t.netReportedSales)} de ${int(t.sales)} do gateway; resto com ${String(feePct).replace('.', ',')}%`
    : feePct > 0 ? `estimado com taxa de ${String(feePct).replace('.', ',')}%` : 'gateway não informou (sem taxa estimada)';
  return (
    <div className="card relative flex flex-col overflow-hidden p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2.5 text-[15px] font-semibold">
          <span className="icon-tile-primary h-8 w-8 [&>svg]:h-4 [&>svg]:w-4" aria-hidden>{icon}</span>{title}
        </h3>
        <span className="text-xs text-muted">{range}</span>
      </div>

      <div className="mt-5 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-muted">{meta ? 'Lucro (líquido − ads)' : 'Líquido (depois de taxas e comissões)'}</p>
          <p className={clsx('num mt-1.5 font-display text-[32px] font-bold leading-none tracking-[-0.02em]', profit !== null && (profit >= 0 ? 'text-ok' : 'text-err'))}>
            {money(meta ? t.profitMinor! : t.netRevenueMinor, cur)}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
            {meta ? <Delta cur={Number(t.profitMinor)} prev={Number(prev.profitMinor ?? 0)} /> : <Delta cur={Number(t.netRevenueMinor)} prev={Number(prev.netRevenueMinor)} />}
            <span>vs. {compareLabel}</span>
            {margin !== null && Math.abs(margin) >= 0.005 && <span>· margem {pct(margin, 0)}</span>}
          </div>
        </div>
        {meta && cumulative.length > 1 && <Sparkline values={cumulative} height={56} color={profit !== null && profit < 0 ? '#f43f5e' : '#34d399'} className="w-[34%] max-w-[160px] shrink-0" />}
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-3">
        <ResultStat label="Faturamento bruto" value={money(t.revenueMinor, cur)} sub={<span className="text-xs text-muted">{int(t.sales)} venda{t.sales === 1 ? '' : 's'}</span>} />
        <ResultStat label="Líquido" value={money(t.netRevenueMinor, cur)} sub={<span className="block text-xs leading-snug text-muted" title={fees > 0 ? `${money(fees, cur)} ficaram com gateway, afiliados e coprodutores` : undefined}>{netSub}</span>} />
        <ResultStat label="Investido em ads" value={t.spendMinor !== null ? money(t.spendMinor, cur) : '—'} sub={t.spendMinor !== null ? <Delta cur={Number(t.spendMinor)} prev={Number(prev.spendMinor ?? 0)} invert /> : <span className="text-xs text-muted">Meta não conectado</span>} />
        <ResultStat label="ROAS (bruto ÷ ads)" value={ratio(t.roas)} sub={<Delta cur={Number(t.revenueMinor)} prev={Number(prev.revenueMinor)} />} />
      </dl>

      {footer && <p className="mt-5 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-border pt-4 text-[13px] text-muted">{footer}</p>}
    </div>
  );
}

function ResultStat({ label, value, sub }: { label: string; value: ReactNode; sub: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl bg-surface-2/50 px-3 py-2.5 ring-1 ring-inset ring-border">
      <dt className="truncate text-xs text-muted">{label}</dt>
      <dd className="num mt-1 truncate text-[15px] font-semibold">{value}</dd>
      <div className="mt-1">{sub}</div>
    </div>
  );
}

function PendingCard({ c }: { c: Kpis }) {
  const n = c.pending.count;
  return (
    <section className="card-gold flex flex-col p-6 lg:p-7" aria-labelledby="pend-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="pend-title" className="flex items-center gap-2.5 text-[15px] font-semibold text-amber-600 dark:text-amber-300">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-400/20 ring-1 ring-inset ring-amber-400/30" aria-hidden><Timer className="h-4 w-4" /></span>
          Vendas pendentes
        </h2>
        <span className="num rounded-full bg-amber-400/20 px-2.5 py-0.5 text-xs font-bold text-amber-700 ring-1 ring-inset ring-amber-400/30 dark:text-amber-200" aria-label={`${n} pendentes`}>{int(n)}</span>
      </div>
      <p className="num mt-4 font-display text-[34px] font-bold leading-none tracking-[-0.02em]">
        {c.pending.amountMinor && c.pending.currency ? money(c.pending.amountMinor, c.pending.currency) : n > 0 ? `${int(n)} em aberto` : 'R$ 0,00'}
      </p>
      <p className="mt-3 text-[13px] text-muted">PIX ou boleto gerado e ainda não pago{c.paymentsCreated ? ` — ${pct(n / c.paymentsCreated, 0)} dos pedidos do período` : ''}. Não conta como venda até o gateway aprovar.</p>
      <Link to="/vendas?status=pending" className="mt-auto inline-flex items-center gap-1 pt-5 text-sm font-semibold text-amber-600 hover:underline dark:text-amber-300">Ver pendentes <ArrowRight className="h-4 w-4" aria-hidden /></Link>
    </section>
  );
}

export default function DashboardPage() {
  useNamesHidden(); // redesenha os nomes ao ligar/desligar o olho
  const s = useSession();
  const period = usePeriod('today');
  const filters = new URLSearchParams(location.search);
  const provider = filters.get('origem') ?? '';
  const pixelId = filters.get('pixel') ?? '';
  const pixels = useQuery({ queryKey: ['pixels'], queryFn: () => get('/v1/pixels') });
  const q = useQuery<Dashboard>({
    queryKey: ['dashboard', period.query, provider, pixelId],
    queryFn: ({ signal }) => get(`/v1/reports/dashboard${qs({ ...period.query, provider, pixelId })}`, signal),
    refetchInterval: 60_000,
  });
  const cur = s.currency;
  const firstName = (s.user.name ?? '').replace(/\[.*?\]/g, '').trim().split(/\s+/)[0];

  return (
    <>
      <PageHeader title="Resumo" eyebrow={`${greeting()}${firstName ? `, ${firstName}` : ''}`}
        description={`Vendas confirmadas, investimento e retorno — valores em ${cur}, fuso ${s.org.timezone}.`}
        actions={<>
          <PeriodPicker period={period} />
          <Select aria-label="Origem" value={provider} onChange={(e) => period.set({ origem: e.target.value })} className="w-[190px]">
            <option value="">Todas as origens</option>
            {Object.entries(PROVIDER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Select aria-label="Pixel" value={pixelId} onChange={(e) => period.set({ pixel: e.target.value })} className="w-[180px]">
            <option value="">Todos os pixels</option>
            {(pixels.data?.pixels ?? []).map((p: any) => <option key={p.id} value={p.id}>{mask('pixel', p.name)}</option>)}
          </Select>
        </>} />

      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card> : !q.data ? <DashboardSkeleton /> : (() => {
        const d = q.data;
        const c = d.current;
        const p = d.previous;
        const metaOn = c.meta.connected;
        const revTrend = c.series.map((x) => minorToNumber(x.revenueMinor, cur));
        const salesTrend = c.series.map((x) => x.sales);
        return (
          <div className="space-y-6">
            <GettingStarted />
            {d.openAlerts > 0 && (
              <Callout tone="warn" title={`${d.openAlerts} alerta(s) aberto(s) na operação`} action={<Link to="/diagnostico" className="text-sm font-semibold text-primary hover:underline">Ver diagnóstico →</Link>}>
                Há falhas de entrega ou de configuração que podem afetar a atribuição.
              </Callout>
            )}
            {c.unconvertedSales > 0 && (
              <Callout tone="info" title={`${c.unconvertedSales} venda(s) em outra moeda sem cotação disponível`}>
                Elas aparecem na contagem, mas não somam na receita até a cotação do dia ser obtida. Nenhuma conversão é estimada.
              </Callout>
            )}

            {/* Destaque: faturamento aprovado (azul) + gastos com ads + vendas pendentes (dourado) */}
            <div className="grid gap-6 lg:grid-cols-2 2xl:grid-cols-[1.55fr_1fr_1fr]">
              <section className="hero-blue flex flex-col gap-6 p-6 sm:flex-row sm:items-center lg:col-span-2 lg:p-8 2xl:col-span-1" aria-labelledby="rev-title">
                <div className="relative min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p id="rev-title" className="flex items-center gap-2 text-sm font-medium text-white/80">
                      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 ring-1 ring-inset ring-white/15" aria-hidden><CheckCircle2 className="h-4 w-4" /></span>
                      Faturamento aprovado · {period.label.toLowerCase()}
                    </p>
                    <HeroDelta cur={Number(c.revenueMinor)} prev={Number(p.revenueMinor)} />
                  </div>
                  <p className="mt-4 font-display text-[42px] font-bold leading-none tracking-[-0.02em] sm:text-[56px]">
                    <AnimatedMoney minor={c.revenueMinor} currency={cur} />
                  </p>
                  <div className="mt-5 flex flex-wrap gap-2">
                    <span className="hero-chip">{int(c.sales)} venda{c.sales === 1 ? '' : 's'}</span>
                    <span className="hero-chip">Ticket médio {c.averageTicketMinor ? money(c.averageTicketMinor, cur) : '—'}</span>
                    <span className="hero-chip-ok">Aprovação em {pct(c.approvalRate, 0)}</span>
                    {c.refunds.count > 0 && <span className="hero-chip">{int(c.refunds.count)} reembolso{c.refunds.count === 1 ? '' : 's'}</span>}
                  </div>
                </div>
                <HeroSpark c={c} cur={cur} />
              </section>

              <AdSpendCard c={c} p={p} cur={cur} periodLabel={period.label} filtered={!!(provider || pixelId)} />
              <PendingCard c={c} />
            </div>

            <BusinessResult cur={cur} />

            {/* Indicadores com barra de progresso */}
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Conversão do checkout" tone="info" icon={<ShoppingCart />} value={pct(c.funnel.initiateCheckouts ? c.sales / c.funnel.initiateCheckouts : null)}
                help="Vendas confirmadas ÷ InitiateCheckout (cliques para o checkout) do pixel no período."
                meter={c.funnel.initiateCheckouts ? c.sales / c.funnel.initiateCheckouts : 0} sub={`${int(c.funnel.initiateCheckouts)} checkouts iniciados`} />
              <Kpi label="Taxa de aprovação" tone="violet" icon={<CheckCircle2 />} value={pct(c.approvalRate)} help="Aprovados (incluindo depois reembolsados) ÷ pagamentos criados no período."
                meter={c.approvalRate ?? 0} sub={<Delta cur={c.approvalRate ?? 0} prev={p.approvalRate ?? 0} />} />
              <Kpi label="Pedidos gerados" tone="primary" icon={<Receipt />} value={int(c.paymentsCreated)} help="Pagamentos criados no período (PIX/boleto gerado, cartão etc.)."
                meter={c.paymentsCreated ? c.sales / c.paymentsCreated : 0} sub={`${int(c.sales)} pagos · ${int(c.pending.count)} pendentes`} />
              <Kpi label="Reembolsos" tone="err" icon={<RotateCcw />} value={int(c.refunds.count)} help="Revertidos no período; já abatidos da receita."
                meter={c.sales + c.refunds.count ? c.refunds.count / (c.sales + c.refunds.count) : 0} sub={money(c.refunds.amountMinor, cur)} />
            </div>

            {/* Vendas por hora + por origem */}
            <div className="grid gap-6 xl:grid-cols-[1.65fr_1fr]">
              <Card title="Vendas por hora" description={`Vendas confirmadas por horário · fuso ${s.org.timezone}`} icon={<BarChart3 />}
                actions={<Badge tone="primary">{period.label}</Badge>}>
                {c.hourly ? <HourlyBars data={c.hourly} currency={cur} highlightHour={peakHour(c.hourly)} /> : <Skeleton className="h-[240px]" />}
                {c.hourly && c.sales > 0 && (
                  <p className="mt-3 text-xs text-muted">Horário de pico: <span className="font-semibold text-fg">{String(peakHour(c.hourly)).padStart(2, '0')}h</span> · {int(c.hourly[peakHour(c.hourly)]!.sales)} venda(s)</p>
                )}
              </Card>
              <Card title="Vendas por origem" description="Gateway ou checkout de onde veio cada venda" icon={<PieIcon />}>
                <Donut currency={cur} centerLabel="vendas"
                  items={(c.byProvider ?? []).map((x) => ({ key: x.provider, label: PROVIDER_LABEL[x.provider] ?? x.provider, sales: x.sales, revenueMinor: x.revenueMinor }))} />
              </Card>
            </div>

            {/* Receita diária + retorno */}
            <div className="grid gap-6 xl:grid-cols-[1.65fr_1fr]">
              {c.series.length > 1 ? (
                <Card title="Receita por dia" description={metaOn ? 'Receita confirmada × investimento na Meta' : 'Receita confirmada no período'} icon={<TrendingUp />}>
                  <RevenueChart data={c.series} currency={cur} showSpend={metaOn} />
                </Card>
              ) : (
                <Card title="Funil de conversão" description="Cliques e visualizações vêm da Meta; PageView e InitiateCheckout, do pixel" icon={<Zap />}>
                  <Funnel f={c.funnel} />
                </Card>
              )}
              <ReturnCard c={c} p={p} cur={cur} />
            </div>

            <div className="grid gap-6 lg:grid-cols-[1.25fr_1fr]">
              <TopCampaigns query={period.query} currency={cur} />
              <RecentSales />
            </div>

            <div className={clsx('grid gap-6', c.series.length > 1 && 'lg:grid-cols-2')}>
              <Card title="Metas de faturamento" description="Hoje e mês corrente, independentemente do filtro" icon={<Target />}>
                <div className="grid grid-cols-2 gap-4">
                  <Goal label="Meta diária" goal={d.goals.daily.goalMinor} achieved={d.goals.daily.achievedMinor} currency={cur} />
                  <Goal label="Meta mensal" goal={d.goals.monthly.goalMinor} achieved={d.goals.monthly.achievedMinor} currency={cur} />
                </div>
              </Card>
              {c.series.length > 1 && (
                <Card title="Funil de conversão" description="Cliques e visualizações vêm da Meta; PageView e InitiateCheckout, do pixel" icon={<Zap />}>
                  <Funnel f={c.funnel} />
                </Card>
              )}
            </div>

            <DeliveryCard d={d} c={c} cur={cur} metaOn={metaOn} />
          </div>
        );
      })()}
    </>
  );
}

function ReturnCard({ c, p, cur }: { c: Kpis; p: Kpis; cur: string }) {
  if (!c.meta.connected) {
    return (
      <section className="card relative flex flex-col justify-between overflow-hidden p-6">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-primary/15 via-transparent to-accent/10" aria-hidden />
        <div className="relative">
          <span className="icon-tile-primary h-11 w-11 [&>svg]:h-5 [&>svg]:w-5" aria-hidden><BarChart3 /></span>
          <h2 className="mt-4 text-lg font-semibold">Veja o retorno real dos anúncios</h2>
          <p className="mt-1.5 text-sm text-muted">Conecte o Meta Ads para cruzar investimento com vendas confirmadas: ROAS, custo por compra e resultado, por dia e por campanha.</p>
        </div>
        <Link to="/integracoes/meta" className="relative mt-6"><Button variant="primary" className="w-full" icon={<ArrowRight className="h-4 w-4" />}>Conectar Meta Ads</Button></Link>
      </section>
    );
  }
  const roas = c.roas ?? 0;
  const profit = c.profitMinor !== null ? Number(c.profitMinor) : null;
  return (
    <section className="card p-6" aria-labelledby="ret-title">
      <h2 id="ret-title" className="flex items-center gap-1.5 text-sm font-medium text-muted">Retorno sobre investimento <Help text="ROAS = receita confirmada ÷ investimento. O anel completa em 3x." /></h2>
      <div className="mt-4 flex items-center gap-6">
        <ProgressRing value={roas / 3} size={120} stroke={10} label={`ROAS ${ratio(c.roas)}`} done={roas >= 1}>
          <span className="num text-2xl font-semibold">{ratio(c.roas)}</span>
          <span className="text-[11px] text-muted">ROAS</span>
        </ProgressRing>
        <dl className="min-w-0 flex-1 space-y-3 text-sm">
          <div><dt className="text-muted">Investimento Meta</dt><dd className="num text-lg font-semibold">{money(c.meta.spendMinor!, cur)}</dd>
            <Delta cur={Number(c.meta.spendMinor)} prev={Number(p.meta.spendMinor ?? 0)} invert /></div>
          <div><dt className="text-muted">Custo por compra</dt><dd className="num font-semibold">{c.cpaMinor ? money(c.cpaMinor, cur) : '—'}</dd></div>
        </dl>
      </div>
      {profit !== null && (
        <div className={clsx('mt-5 flex items-center justify-between rounded-2xl px-4 py-3 text-sm ring-1 ring-inset', profit >= 0 ? 'bg-ok/10 ring-ok/20' : 'bg-err/10 ring-err/20')}>
          <span className="text-muted">Lucro (líquido − investimento)</span>
          <span className={clsx('num font-semibold', profit >= 0 ? 'text-ok' : 'text-err')}>{money(c.profitMinor!, cur)}</span>
        </div>
      )}
    </section>
  );
}

function Goal({ label, goal, achieved, currency }: { label: string; goal: string; achieved: string; currency: string }) {
  const g = Number(goal);
  const p = g > 0 ? Number(achieved) / g : 0;
  return (
    <div className="flex flex-col items-center rounded-2xl border border-border bg-surface-2/40 p-4 text-center">
      <ProgressRing value={p} size={96} stroke={9} label={label} done={g > 0 && p >= 1}>
        <span className="num text-lg font-semibold">{g > 0 ? pct(Math.min(p, 9.99), 0) : '—'}</span>
      </ProgressRing>
      <p className="mt-3 text-[13px] font-semibold">{label}</p>
      <p className="num mt-0.5 text-xs text-muted">{money(achieved, currency)}{g > 0 && <> de {money(goal, currency)}</>}</p>
      {g <= 0 ? <Link className="mt-1 text-xs font-semibold text-primary hover:underline" to="/configuracoes">Definir meta</Link>
        : p >= 1 ? <p className="mt-1 text-xs font-semibold text-ok">Meta atingida 🎉</p> : null}
    </div>
  );
}

function Funnel({ f }: { f: Kpis['funnel'] }) {
  const stages = [
    { label: 'Cliques no link', n: f.linkClicks },
    { label: 'Visualizações (Meta)', n: f.landingPageViews },
    { label: 'PageView (pixel)', n: f.pageViews },
    { label: 'InitiateCheckout', n: f.initiateCheckouts },
    { label: 'Vendas confirmadas', n: f.sales },
  ].filter((s) => s.n !== null) as Array<{ label: string; n: number }>;
  const max = Math.max(1, ...stages.map((s) => s.n));
  return (
    <ol className="space-y-3.5">
      {stages.map((s, i) => {
        const prev = i > 0 ? stages[i - 1]!.n : null;
        const last = i === stages.length - 1;
        return (
          <li key={s.label}>
            <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[13px]">
              <span className={clsx(last && 'font-semibold')}>{s.label}</span>
              <span className="num text-muted"><span className="font-semibold text-fg">{int(s.n)}</span>{prev ? <span className="ml-1.5 text-xs">{pct(s.n / prev)}</span> : null}</span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-surface-3">
              <div className={clsx('h-full rounded-full transition-[width] duration-700', last ? 'bg-gradient-to-r from-[#60a5fa] to-[#2563eb]' : 'bg-primary/45')}
                style={{ width: `${Math.max(2, (s.n / max) * 100)}%` }} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function RecentSales({ className }: { className?: string }) {
  const q = useQuery<{ payments: RecentPayment[] }>({
    queryKey: ['recent-sales'],
    queryFn: ({ signal }) => get(`/v1/payments${qs({ preset: 'last_30d', page: 1 })}`, signal),
    refetchInterval: 15_000,
  });
  const items = (q.data?.payments ?? []).slice(0, 6);
  return (
    <Card className={className} title={<span className="flex items-center gap-2">Últimas vendas <span className="live-dot" aria-hidden /></span>}
      description="Atualiza sozinho a cada 15 s" icon={<Radio />} padded={false}
      actions={<Link to="/vendas" className="text-xs font-semibold text-primary hover:underline">Ver todas →</Link>}>
      {!q.data ? <div className="space-y-3 p-5">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
        : items.length === 0 ? <p className="px-5 py-10 text-center text-sm text-muted">Nenhum pagamento nos últimos 30 dias.</p>
        : (
          <ul className="divide-y divide-border/70">
            {items.map((p) => (
              <li key={p.id}>
                <Link to={`/vendas/${p.id}`} className="flex items-center gap-3 px-5 py-3 transition hover:bg-surface-2/60">
                  <Avatar name={PROVIDER_LABEL[p.provider] ?? p.provider} className="rounded-xl" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium"><Name kind="campanha" value={p.utm_campaign} fallback={PROVIDER_LABEL[p.provider] ?? p.provider} /></p>
                    <p className="truncate text-xs text-muted">{PROVIDER_LABEL[p.provider] ?? p.provider} · {relative(p.approved_at ?? p.created_at)}</p>
                  </div>
                  <div className="text-right">
                    <p className="num text-sm font-semibold">{p.amount_minor && p.currency ? money(p.amount_minor, p.currency) : '—'}</p>
                    <Badge tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status] ?? p.status}</Badge>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
    </Card>
  );
}

interface AttrRow { source: string; key: string; pageViews: number; initiateCheckouts: number; sales: number; revenueMinor: string }

/** Ranking das campanhas (utm_campaign) por receita confirmada no período. */
function TopCampaigns({ query, currency }: { query: Record<string, string | undefined>; currency: string }) {
  useNamesHidden();
  const q = useQuery<{ rows: AttrRow[] }>({
    queryKey: ['top-campaigns', query],
    queryFn: ({ signal }) => get(`/v1/reports/attribution${qs({ ...query, dimension: 'utm_campaign' })}`, signal),
    refetchInterval: 60_000,
  });
  const byKey = new Map<string, { key: string; sales: number; revenue: number; pageViews: number }>();
  for (const r of q.data?.rows ?? []) {
    if (r.key === '—') continue;
    const x = byKey.get(r.key) ?? { key: r.key, sales: 0, revenue: 0, pageViews: 0 };
    x.sales += r.sales; x.revenue += Number(r.revenueMinor); x.pageViews += r.pageViews;
    byKey.set(r.key, x);
  }
  const list = [...byKey.values()].filter((x) => x.sales > 0).sort((a, b) => b.revenue - a.revenue || b.sales - a.sales);
  const top = list.slice(0, 5);
  const totalRev = list.reduce((t, x) => t + x.revenue, 0);
  const max = Math.max(1, ...top.map((x) => x.revenue));
  const medal = ['bg-gradient-to-br from-amber-300 to-amber-500 text-amber-950', 'bg-gradient-to-br from-slate-200 to-slate-400 text-slate-800', 'bg-gradient-to-br from-orange-300 to-orange-500 text-orange-950'];
  return (
    <Card title="Campanhas que mais venderam" description="Receita confirmada por utm_campaign no período" icon={<Trophy />}
      actions={<Link to="/campanhas" className="text-xs font-semibold text-primary hover:underline">Campanhas →</Link>}>
      {!q.data ? <div className="space-y-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
        : top.length === 0 ? (
          <div className="flex flex-col items-center py-8 text-center">
            <span className="icon-tile h-11 w-11 [&>svg]:h-5 [&>svg]:w-5" aria-hidden><Megaphone /></span>
            <p className="mt-3 text-sm font-semibold">Nenhuma venda com campanha no período</p>
            <p className="mt-1 max-w-sm text-xs text-muted">Cole os <Link to="/integracoes" className="font-semibold text-primary hover:underline">parâmetros de URL recomendados</Link> em todos os anúncios da Meta para ver o ranking aqui.</p>
          </div>
        ) : (
          <ol className="space-y-4">
            {top.map((x, i) => (
              <li key={x.key} className="flex items-center gap-3">
                <span className={clsx('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold', medal[i] ?? 'bg-surface-3 text-muted')}>{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 truncate text-sm font-semibold"><Name kind="campanha" value={x.key} /></p>
                    <p className="num shrink-0 text-sm font-bold">{money(String(x.revenue), currency)}</p>
                  </div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-3">
                    <div className="h-full rounded-full bg-gradient-to-r from-[#60a5fa] to-[#38bdf8] transition-[width] duration-700" style={{ width: `${Math.max(3, (x.revenue / max) * 100)}%` }} />
                  </div>
                  <p className="mt-1 flex justify-between text-[11px] text-muted">
                    <span>{int(x.sales)} venda{x.sales === 1 ? '' : 's'}{x.pageViews > 0 && <> · conversão {pct(x.sales / x.pageViews)}</>}</span>
                    <span className="num">{pct(totalRev > 0 ? x.revenue / totalRev : 0)} da receita</span>
                  </p>
                </div>
              </li>
            ))}
            {list.length > top.length && <li className="text-xs text-muted">+{list.length - top.length} outra(s) campanha(s) com vendas</li>}
          </ol>
        )}
    </Card>
  );
}

function DeliveryCard({ d, c, cur, metaOn }: { d: Dashboard; c: Kpis; cur: string; metaOn: boolean }) {
  const sent = d.events.capi.sent ?? 0;
  const queued = (d.events.capi.pending ?? 0) + (d.events.capi.sending ?? 0);
  const dead = d.events.capi.dead ?? 0;
  const total = Math.max(1, sent + queued + dead);
  const seg = [
    { label: 'Enviados', n: sent, cls: 'bg-ok' },
    { label: 'Na fila', n: queued, cls: 'bg-warn' },
    { label: 'Falhas', n: dead, cls: 'bg-err' },
  ];
  return (
    <Card title="Eventos e entrega à Meta" description="Rastreamento do navegador e envio pela Conversions API" icon={<Zap />}
      actions={<Link to="/diagnostico" className="text-xs font-semibold text-primary hover:underline">Diagnóstico →</Link>}>
      <div className="grid gap-6 lg:grid-cols-[1fr_1.3fr]">
        <dl className="grid grid-cols-2 gap-4 text-sm">
          <div><dt className="text-muted">Eventos recebidos</dt><dd className="num mt-1 text-2xl font-semibold">{int(d.events.received)}</dd></div>
          <div><dt className="text-muted">Enviados à Meta</dt><dd className="num mt-1 text-2xl font-semibold">{int(sent)}</dd></div>
          <div><dt className="text-muted">Na fila</dt><dd className="num mt-1 text-2xl font-semibold">{int(queued)}</dd></div>
          <div><dt className="text-muted">Falhas definitivas</dt><dd className="num mt-1 flex items-center gap-2 text-2xl font-semibold">{int(dead)}{dead > 0 && <AlertTriangle className="h-4 w-4 text-err" aria-label="Há falhas" />}</dd></div>
        </dl>
        <div>
          <p className="text-[13px] font-medium">Situação dos envios no período</p>
          <div className="mt-3 flex h-3 gap-0.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
            {sent + queued + dead > 0 && seg.map((x) => x.n > 0 && <div key={x.label} className={clsx('h-full first:rounded-l-full last:rounded-r-full', x.cls)} style={{ width: `${(x.n / total) * 100}%` }} />)}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
            {seg.map((x) => <li key={x.label} className="flex items-center gap-1.5"><span className={clsx('h-2 w-2 rounded-full', x.cls)} aria-hidden />{x.label}: <span className="num font-semibold text-fg">{int(x.n)}</span></li>)}
          </ul>
          {metaOn && (
            <div className="mt-4 rounded-2xl bg-surface-2/60 p-4 text-sm">
              <p className="flex items-center gap-2 font-medium">Atribuído pela Meta <Badge tone="neutral">referência</Badge></p>
              <p className="mt-1 text-muted">{int(c.meta.purchases ?? 0)} compras · {money(c.meta.revenueMinor ?? '0', cur)}. A Meta usa a própria janela de atribuição e inclui os Purchases que o PayTracking enviou — por isso não soma à receita confirmada.</p>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-[1.65fr_1fr]">
        <div className="card p-7"><Skeleton className="h-4 w-36" /><Skeleton className="mt-4 h-12 w-64" /><Skeleton className="mt-4 h-4 w-48" /><Skeleton className="mt-8 h-40 w-full" /></div>
        <div className="card p-6"><Skeleton className="h-4 w-40" /><Skeleton className="mx-auto mt-6 h-28 w-28 rounded-full" /><Skeleton className="mt-6 h-10 w-full" /></div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <div key={i} className="card p-5"><Skeleton className="h-4 w-28" /><Skeleton className="mt-4 h-7 w-24" /><Skeleton className="mt-3 h-3 w-20" /></div>)}</div>
    </div>
  );
}
