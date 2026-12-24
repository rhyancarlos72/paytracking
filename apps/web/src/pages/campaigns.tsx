import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, ArrowUpDown, CircleDollarSign, Clock, Copy, Flame, Info, Megaphone, MousePointerClick, Pause, Pencil, Play, RefreshCw, Repeat, Search, Send, ShoppingBag, Target, TrendingDown, TrendingUp, Trophy, Wallet, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PeriodPicker, usePeriod } from '../components/period';
import { AdAccountBar, useAdAccounts } from '../components/ad-account-bar';
import { PageHeader } from '../components/shell';
import { useToast } from '../components/toast';
import { CopyToAccountModal, loadEntityPixels, needsPixelSwap, PixelSwapModal, type EntityPixels } from '../components/copy-to-account';
import { Badge, Button, Callout, Card, ConfirmButton, EmptyState, ErrorState, Input, Segmented, Skeleton } from '../components/ui';
import { post } from '../lib/api';
import { CAMPAIGNS_GC_MS, campaignsKey, fetchCampaigns } from '../lib/campaigns-query';
import { exponent, int, minorToNumber, money, pct, ratio } from '../lib/format';
import { alias, Name, useNamesHidden } from '../lib/privacy';
import { useSession } from '../lib/session';

interface Row {
  id: string; name: string; status: string; effectiveStatus: string; campaignId?: string; campaignName?: string; adsetId?: string; adsetName?: string;
  budget: { type: 'daily' | 'lifetime'; amountMinor: string; currency: string } | null;
  spendMinor: string; cpcMinor: string; impressions: number; clicks: number; linkClicks: number; uniqueLinkClicks?: number; landingPageViews: number; ctr: number;
  meta: { purchases: number; revenueMinor: string }; tracked: { sales: number; revenueMinor: string; unconverted: number; pending?: number; pendingRevenueMinor?: string };
}
interface Resp { connected: boolean; /** idade dos dados da Meta, em segundos */ ageSec?: number; accountCurrency: string; reportingCurrency: string; fx: { date: string; converted: boolean; rate: string | null }; rows: Row[]; unattributed?: { sales: number; revenueMinor: string; noUtm: number; unknownCampaign: number; pending?: number; pendingRevenueMinor?: string } }

type Source = 'tracked' | 'meta';
type SortKey = 'name' | 'spend' | 'sales' | 'pending' | 'revenue' | 'roas' | 'cpa' | 'ctr' | 'cpc' | 'uclicks';

const PAGE = 50;
const WIDE = '(min-width: 768px)';
function useWide() {
  const [w, setW] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const m = matchMedia(WIDE);
    const f = () => setW(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return w;
}

/** Faixa de ROAS: prejuízo (< 1), no limite (1–2), lucrativo (2–3), excelente (≥ 3). */
function roasTier(roas: number | null) {
  if (roas === null) return { label: 'sem gasto', cls: 'bg-surface-3 text-muted ring-border', bar: 'bg-subtle' };
  if (roas < 1) return { label: 'prejuízo', cls: 'bg-err/10 text-err ring-err/25', bar: 'bg-err' };
  if (roas < 2) return { label: 'no limite', cls: 'bg-warn/10 text-warn ring-warn/25', bar: 'bg-warn' };
  if (roas < 3) return { label: 'lucrativo', cls: 'bg-ok/10 text-ok ring-ok/25', bar: 'bg-ok' };
  return { label: 'excelente', cls: 'bg-ok/15 text-ok ring-ok/35', bar: 'bg-ok' };
}

function RoasPill({ roas }: { roas: number | null }) {
  const t = roasTier(roas);
  return (
    <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset', t.cls)} title={t.label}>
      <span className="num">{ratio(roas)}</span><span className="hidden font-medium opacity-80 2xl:inline">{t.label}</span>
    </span>
  );
}

export default function CampaignsPage() {
  const s = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const period = usePeriod('today');
  const [sp, setSp] = useSearchParams();
  const hideNames = useNamesHidden();
  const level = (sp.get('nivel') as 'campaign' | 'adset' | 'ad') || 'campaign';
  const campaignIds = sp.get('campanhas') ?? '';
  const adsetIds = level === 'ad' ? sp.get('conjuntos') ?? '' : '';
  const [source, setSource] = useState<Source>('tracked');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'spend', dir: -1 });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'paused'>('all');
  const [onlySales, setOnlySales] = useState(false);
  const kind = level === 'campaign' ? 'campanha' : level === 'adset' ? 'conjunto' : 'anuncio';
  /** "campanha"/"conjunto"/"anúncio" no singular ou plural, para os textos */
  const noun = (n: number) => (kind === 'campanha' ? (n === 1 ? 'campanha' : 'campanhas') : kind === 'conjunto' ? (n === 1 ? 'conjunto' : 'conjuntos') : (n === 1 ? 'anúncio' : 'anúncios'));
  const fem = kind === 'campanha';

  const key = campaignsKey(period.query, level, campaignIds, adsetIds);
  // "Atualizar" busca direto na Meta (o servidor não usa os números guardados nesse pedido)
  const freshRef = useRef(false);
  const staleRuns = useRef(0);
  const q = useQuery<Resp>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const fresh = freshRef.current;
      freshRef.current = false;
      const r: Resp = await fetchCampaigns(period.query, level, campaignIds, adsetIds, fresh, signal);
      staleRuns.current = (r.ageSec ?? 0) > 120 ? staleRuns.current + 1 : 0;
      return r;
    },
    gcTime: CAMPAIGNS_GC_MS,
    retry: 1,
    // veio uma cópia mais antiga (o servidor já está buscando a nova): confere de novo em 5 s, no máximo 6 vezes;
    // no resto do tempo a cada 3 min, porque os dados da Meta mudam pouco minuto a minuto
    refetchInterval: (x) => ((x.state.data?.ageSec ?? 0) > 120 && staleRuns.current <= 6 ? 5000 : 180_000),
  });
  const wide = useWide();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!q.isLoading) return;
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, [q.isLoading]);

  const accounts = useAdAccounts();
  const noAccount = !!accounts.data?.accounts.length && !accounts.data.selected;

  const act = useMutation({
    mutationFn: ({ id, path, body }: { id: string; path: string; body: object }) => post(`/v1/meta/entities/${id}/${path}`, body),
    // pausar/ativar aparece na hora (antes esperava a Meta recarregar a lista inteira)
    onMutate: async (v) => {
      if (v.path !== 'status') return;
      const st = (v.body as { status: string }).status;
      await qc.cancelQueries({ queryKey: ['campaigns'] });
      qc.setQueriesData<Resp>({ queryKey: ['campaigns'] }, (old) => old && ({
        ...old, rows: old.rows.map((r) => (r.id === v.id ? { ...r, status: st, ...(st === 'PAUSED' ? { effectiveStatus: st } : {}) } : r)),
      }));
    },
    onSuccess: (d: any, v) => {
      if (v.path === 'budget' && d?.amountMinor) {
        qc.setQueriesData<Resp>({ queryKey: ['campaigns'] }, (old) => old && ({
          ...old, rows: old.rows.map((r) => (r.id === v.id && r.budget ? { ...r, budget: { ...r.budget, amountMinor: String(d.amountMinor) } } : r)),
        }));
      }
      if (v.path === 'duplicate') {
        const parts = [d?.adsets ? `${d.adsets} conjunto(s)` : '', d?.ads ? `${d.ads} anúncio(s)` : ''].filter(Boolean).join(' e ');
        toast.ok('Cópia criada e já ativa', `${parts ? `Com ${parts}. ` : ''}Ela aparece aqui em instantes.`);
        if (d?.failed) toast.err(new Error(d.firstError ?? 'A Meta recusou parte dos itens.'), `${d.failed} item(ns) não foram copiados`);
      } else toast.ok(v.path === 'budget' ? 'Orçamento atualizado na Meta' : 'Alteração enviada à Meta');
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
    },
    onError: (e, v) => {
      toast.err(e);
      if (v.path === 'status') void qc.invalidateQueries({ queryKey: ['campaigns'] }); // desfaz a mudança mostrada
    },
  });

  // duplicar várias de uma vez: uma por vez na Meta (evita bloqueio por excesso de pedidos), com progresso
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  // copiar para outra conta de anúncio: ids escolhidos (linha ou seleção)
  const [copyIds, setCopyIds] = useState<string[] | null>(null);
  // duplicar: se o pixel não tem API de Conversões, pergunta se quer trocar antes
  const [swapAsk, setSwapAsk] = useState<{ ids: string[]; pixels: Record<string, EntityPixels | null>; keep: () => void; manual?: boolean } | null>(null);
  const [checkingPixel, setCheckingPixel] = useState<string | null>(null);
  const askDuplicate = async (ids: string[], keep: () => void) => {
    if (!ids.length || checkingPixel) return;
    setCheckingPixel(ids.length === 1 ? ids[0]! : 'bulk');
    let pixels: Record<string, EntityPixels | null> = {};
    try { pixels = await loadEntityPixels(ids, level); } finally { setCheckingPixel(null); }
    if (ids.some((id) => needsPixelSwap(pixels[id]))) setSwapAsk({ ids, pixels, keep });
    else keep();
  };
  // "Duplicar com outro pixel": escolha manual, mesmo quando o pixel atual já tem API de Conversões
  const duplicateWithPixel = async (ids: string[]) => {
    if (!ids.length || checkingPixel) return;
    setCheckingPixel(ids.length === 1 ? ids[0]! : 'bulk');
    let pixels: Record<string, EntityPixels | null> = {};
    try { pixels = await loadEntityPixels(ids, level); } finally { setCheckingPixel(null); }
    if (!ids.some((id) => pixels[id]?.current.length)) { toast.err(new Error('Não achamos pixel nos conjuntos (a otimização não usa pixel).'), 'Nada para trocar'); return; }
    setSwapAsk({ ids, pixels, keep: () => {}, manual: true });
  };
  const duplicateSelected = async () => {
    const ids = [...selected];
    if (!ids.length || bulk) return;
    setBulk({ done: 0, total: ids.length });
    let ok = 0; let adsets = 0; let ads = 0; let partial = 0; const errors: string[] = [];
    for (const id of ids) {
      try {
        const d: any = await post(`/v1/meta/entities/${id}/duplicate`, { type: level });
        ok++; adsets += d?.adsets ?? 0; ads += d?.ads ?? 0; partial += d?.failed ?? 0;
      } catch (e) {
        const name = q.data?.rows.find((r) => r.id === id)?.name ?? id;
        errors.push(`${hideNames ? alias(kind, name) : name}: ${e instanceof Error ? e.message : 'erro'}`);
      }
      setBulk((b) => b && { ...b, done: b.done + 1 });
    }
    setBulk(null);
    setSelected(new Set());
    void qc.invalidateQueries({ queryKey: ['campaigns'] });
    if (ok) {
      const parts = [adsets ? `${adsets} conjunto(s)` : '', ads ? `${ads} anúncio(s)` : ''].filter(Boolean).join(' e ');
      toast.ok(`${ok} ${noun(ok)} duplicad${fem ? 'a' : 'o'}${ok === 1 ? '' : 's'} e já ativ${fem ? 'a' : 'o'}${ok === 1 ? '' : 's'}`,
        level === 'ad' ? 'Mesmo post (curtidas e comentários juntos). As cópias aparecem aqui em instantes.' : `${parts ? `Com ${parts}. ` : ''}As cópias aparecem aqui em instantes.`);
    }
    if (partial) toast.err(new Error('A Meta recusou parte dos itens.'), `${partial} item(ns) não foram copiados`);
    if (errors.length) toast.err(new Error(errors.slice(0, 3).join(' · ')), `${errors.length} não ${errors.length === 1 ? `foi duplicad${fem ? 'a' : 'o'}` : `foram duplicad${fem ? 'a' : 'o'}s`}`);
  };
  const toggle = (id: string, on: boolean) => setSelected((p) => { const n = new Set(p); on ? n.add(id) : n.delete(id); return n; });

  const cur = s.currency;
  const all = useMemo(() => (q.data?.rows ?? []).map((r) => {
    const sales = source === 'tracked' ? r.tracked.sales : r.meta.purchases;
    const revenue = Number(source === 'tracked' ? r.tracked.revenueMinor : r.meta.revenueMinor);
    const spend = Number(r.spendMinor);
    return { r, sales, pending: r.tracked.pending ?? 0, pendingRevenue: Number(r.tracked.pendingRevenueMinor ?? 0), revenue, spend, roas: spend > 0 ? revenue / spend : null, cpa: sales > 0 ? spend / sales : null, cpc: r.linkClicks > 0 ? spend / r.linkClicks : null, active: r.status === 'ACTIVE' };
  }), [q.data, source]);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = all.filter((x) => (status === 'all' || (status === 'active') === x.active) && (!onlySales || x.sales > 0) && (!term || x.r.name.toLowerCase().includes(term) || (x.r.campaignName ?? '').toLowerCase().includes(term) || (x.r.adsetName ?? '').toLowerCase().includes(term)));
    const val = (x: (typeof list)[number]) => ({ name: x.r.name.toLowerCase(), spend: x.spend, sales: x.sales, pending: x.pending, revenue: x.revenue, roas: x.roas ?? -1, cpa: x.cpa ?? Infinity, ctr: x.r.ctr, cpc: x.cpc ?? Infinity, uclicks: x.r.uniqueLinkClicks ?? 0 })[sort.key];
    return [...list].sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * sort.dir);
  }, [all, sort, search, status, onlySales]);

  // contas com mais de 1.000 campanhas: desenha aos poucos (os totais acima somam todas)
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [level, campaignIds, adsetIds, search, status, onlySales, sort, period.preset, period.since, period.until]);
  const shown = rows.slice(0, limit);
  const tot = rows.reduce((t, x) => ({ spend: t.spend + x.spend, revenue: t.revenue + x.revenue, sales: t.sales + x.sales, pending: t.pending + x.pending, pendingRevenue: t.pendingRevenue + x.pendingRevenue, clicks: t.clicks + x.r.linkClicks, uclicks: t.uclicks + (x.r.uniqueLinkClicks ?? 0), lpv: t.lpv + x.r.landingPageViews }), { spend: 0, revenue: 0, sales: 0, pending: 0, pendingRevenue: 0, clicks: 0, uclicks: 0, lpv: 0 });
  const totRoas = tot.spend > 0 ? tot.revenue / tot.spend : null;
  const profit = tot.revenue - tot.spend;
  const unconverted = (q.data?.rows ?? []).reduce((n, r) => n + (r.tracked.unconverted ?? 0), 0);
  const maxSpend = Math.max(1, ...rows.map((x) => x.spend));
  const counts = { active: all.filter((x) => x.active).length, paused: all.filter((x) => !x.active).length };

  // destaques do período (sobre todas as linhas, não só as filtradas)
  const withSpend = all.filter((x) => x.spend > 0);
  const best = [...withSpend].filter((x) => x.sales > 0).sort((a, b) => (b.roas ?? 0) - (a.roas ?? 0))[0];
  const most = [...all].filter((x) => x.sales > 0).sort((a, b) => b.sales - a.sales || b.revenue - a.revenue)[0];
  const burning = [...withSpend].filter((x) => x.sales === 0).sort((a, b) => b.spend - a.spend);

  const header = (k: SortKey, label: string, right = true) => (
    <th scope="col" className={right ? 'text-right' : undefined} aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
      <button className={clsx('inline-flex items-center gap-1 uppercase transition hover:text-fg', sort.key === k && 'text-fg')} onClick={() => setSort((p) => ({ key: k, dir: p.key === k ? (-p.dir as 1 | -1) : -1 }))}>
        {label}{sort.key === k && (sort.dir === -1 ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
      </button>
    </th>
  );
  // clicar no nome desce um nível: campanha → conjuntos dela; conjunto → anúncios dele
  const drill = (id: string) => {
    const n = new URLSearchParams(sp);
    if (level === 'campaign') { n.set('nivel', 'adset'); n.set('campanhas', id); } else { n.set('nivel', 'ad'); n.set('conjuntos', id); }
    setSp(n); setSelected(new Set());
  };
  const canDrill = level !== 'ad';
  const parentLine = (r: Row) => (level === 'ad' && r.adsetName
    ? <>· <Name kind="conjunto" value={r.adsetName} /></>
    : r.campaignName ? <>· <Name kind="campanha" value={r.campaignName} /></> : null);
  const busyId = act.isPending ? act.variables?.id : undefined;
  // ligado, mas sem rodar porque o conjunto ou a campanha acima está pausado (a Meta mostra "Desativado")
  const heldBy = (r: Row, active: boolean) => {
    const e = (r.effectiveStatus || '').toUpperCase();
    if (!active || e === 'ACTIVE' || e === r.status) return null;
    const by = e === 'ADSET_PAUSED' ? 'conjunto pausado' : e === 'CAMPAIGN_PAUSED' ? 'campanha pausada' : null;
    return by ? <span className="text-warn"> · {by}</span> : null;
  };
  const actions = (r: Row, active: boolean) => {
    const label = hideNames ? alias(kind, r.name) : r.name;
    const can = s.can('admin') && busyId !== r.id && !bulk && !checkingPixel;
    return (
      <div className="inline-flex shrink-0 gap-1">
        <button type="button" aria-label={`${active ? 'Pausar' : 'Ativar'} ${label}`} title={active ? 'Pausar' : 'Ativar'} disabled={!can}
          onClick={() => act.mutate({ id: r.id, path: 'status', body: { status: active ? 'PAUSED' : 'ACTIVE' } })}
          className={clsx('flex h-8 w-8 md:h-6 md:w-6 md:rounded-md items-center justify-center rounded-lg ring-1 ring-inset transition disabled:cursor-not-allowed disabled:opacity-50 [&>svg]:h-4 [&>svg]:w-4 md:[&>svg]:h-3.5 md:[&>svg]:w-3.5',
            active ? 'bg-ok/10 text-ok ring-ok/25 hover:bg-ok/20' : 'bg-surface-2 text-muted ring-border hover:text-fg')}>
          {active ? <Pause /> : <Play />}
        </button>
        <button type="button" aria-label={`Duplicar ${label}`} title="Duplicar (a cópia já nasce ativa)" disabled={!can}
          onClick={() => { void askDuplicate([r.id], () => act.mutate({ id: r.id, path: 'duplicate', body: { type: level } })); }}
          className="flex h-8 w-8 md:h-6 md:w-6 md:rounded-md items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-inset ring-primary/25 transition hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-50 [&>svg]:h-4 [&>svg]:w-4 md:[&>svg]:h-3.5 md:[&>svg]:w-3.5">
          <Copy />
        </button>
        <button type="button" aria-label={`Duplicar ${label} com outro pixel`} title="Duplicar com outro pixel (mesmo post)" disabled={!can}
          onClick={() => { void duplicateWithPixel([r.id]); }}
          className="flex h-8 w-8 md:h-6 md:w-6 md:rounded-md items-center justify-center rounded-lg bg-surface-2 text-muted ring-1 ring-inset ring-border transition hover:text-fg disabled:cursor-not-allowed disabled:opacity-50 [&>svg]:h-4 [&>svg]:w-4 md:[&>svg]:h-3.5 md:[&>svg]:w-3.5">
          <Repeat />
        </button>
        <button type="button" aria-label={`Copiar ${label} para outra conta de anúncio`} title="Copiar para outra conta de anúncio" disabled={!can}
          onClick={() => setCopyIds([r.id])}
          className="flex h-8 w-8 md:h-6 md:w-6 md:rounded-md items-center justify-center rounded-lg bg-surface-2 text-muted ring-1 ring-inset ring-border transition hover:text-fg disabled:cursor-not-allowed disabled:opacity-50 [&>svg]:h-4 [&>svg]:w-4 md:[&>svg]:h-3.5 md:[&>svg]:w-3.5">
          <Send />
        </button>
      </div>
    );
  };
  const budget = (r: Row) => level === 'ad' ? <span className="text-muted" title="Anúncios usam o orçamento do conjunto ou da campanha">—</span> : r.budget
    ? <InlineBudget key={`${r.id}:${r.budget.amountMinor}`} budget={r.budget} editable={s.can('admin')} label={hideNames ? alias(kind, r.name) : r.name}
        onSave={(amount) => act.mutateAsync({ id: r.id, path: 'budget', body: { type: r.budget!.type, amount } })} />
    : <span className="text-muted">—</span>;

  return (
    <>
      <CopyToAccountModal open={!!copyIds} onClose={() => setCopyIds(null)} ids={copyIds ?? []} level={level}
        names={Object.fromEntries((q.data?.rows ?? []).map((r) => [r.id, hideNames ? alias(kind, r.name) : r.name]))}
        onDone={() => setSelected(new Set())} />
      <PixelSwapModal open={!!swapAsk} onClose={() => setSwapAsk(null)} ids={swapAsk?.ids ?? []} level={level} pixels={swapAsk?.pixels ?? {}}
        names={Object.fromEntries((q.data?.rows ?? []).map((r) => [r.id, hideNames ? alias(kind, r.name) : r.name]))}
        onKeep={() => swapAsk?.keep()} onDone={() => setSelected(new Set())} manual={!!swapAsk?.manual} />
      <PageHeader title="Campanhas" eyebrow="Meta Ads" description="Gasto da Meta lado a lado com as vendas confirmadas, casadas por UTM."
        actions={<>
          <PeriodPicker period={period} />
          <Button icon={<RefreshCw className={clsx('h-4 w-4', q.isFetching && 'animate-spin')} />} onClick={() => { freshRef.current = true; void q.refetch(); void accounts.refetch(); }} disabled={q.isFetching}>Atualizar</Button>
        </>} />

      <AdAccountBar onChanged={() => {
        // filtros e seleção são da conta anterior
        const n = new URLSearchParams(sp); n.delete('campanhas'); n.delete('conjuntos'); setSp(n, { replace: true });
        setSelected(new Set()); setCopyIds(null); setSwapAsk(null);
      }} />

      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>
        : q.data && !q.data.connected ? (
          noAccount ? <Card><EmptyState icon={<Megaphone />} title="Escolha a conta de anúncios" description="Selecione a conta no campo acima para ver campanhas, gasto e retorno." /></Card> : <Card><EmptyState icon={<Megaphone />} title="Conecte sua conta de anúncios" description="Autorize o acesso ao Facebook Ads e selecione a conta para ver campanhas, gasto e retorno."
            action={<Link to="/integracoes/meta"><Button variant="primary">Conectar Meta Ads</Button></Link>} /></Card>
        ) : (
          <div className="space-y-5">
            {q.data && q.data.accountCurrency !== q.data.reportingCurrency && (
              <Callout tone={q.data.fx.converted ? 'info' : 'warn'} title={q.data.fx.converted ? `Conta em ${q.data.accountCurrency}: valores convertidos para ${cur}` : `Sem cotação ${q.data.accountCurrency}→${cur} para ${q.data.fx.date}`}>
                {q.data.fx.converted
                  ? `Cotação de ${q.data.fx.date} (1 ${q.data.accountCurrency} = ${Number(q.data.fx.rate).toFixed(4).replace('.', ',')} ${cur}). Orçamentos são exibidos e editados na moeda da conta.`
                  : 'Os valores monetários da Meta não puderam ser convertidos e foram omitidos.'}
              </Callout>
            )}

            {source === 'tracked' && unconverted > 0 && (
              <Callout tone="warn" title={`${unconverted} venda(s) rastreada(s) em outra moeda ainda sem cotação`}>
                Elas contam nas vendas, mas ainda não somam na receita (nenhuma conversão é estimada). O PayTracking busca a cotação oficial do dia da venda automaticamente; atualize em alguns minutos.
              </Callout>
            )}

            {/* Resumo do período */}
            <section className="card relative overflow-hidden" aria-label="Resumo do período">
              <div className="pointer-events-none absolute -right-20 -top-28 h-72 w-72 rounded-full bg-primary/15 blur-3xl" aria-hidden />
              <div className="relative grid grid-cols-2 divide-border md:grid-cols-3 xl:grid-cols-6 xl:divide-x">
                {[
                  { l: 'Investimento', v: money(tot.spend, cur), icon: <Wallet />, sub: `${int(counts.active)} ${fem ? 'ativa(s)' : 'ativo(s)'} · ${int(counts.paused)} ${fem ? 'pausada(s)' : 'pausado(s)'}` },
                  { l: 'Receita', v: money(tot.revenue, cur), icon: <CircleDollarSign />, sub: source === 'tracked' ? 'vendas rastreadas' : 'atribuída pela Meta' },
                  { l: 'Resultado', v: money(profit, cur), icon: profit >= 0 ? <TrendingUp /> : <TrendingDown />, tone: tot.spend > 0 ? (profit >= 0 ? 'text-ok' : 'text-err') : undefined, sub: 'receita − investimento' },
                  { l: 'ROAS', v: ratio(totRoas), icon: <Target />, tone: totRoas === null ? undefined : totRoas >= 1 ? 'text-ok' : 'text-err', sub: roasTier(totRoas).label },
                  { l: 'Vendas', v: int(tot.sales), icon: <ShoppingBag />, sub: [tot.sales > 0 ? `CPA ${money(Math.round(tot.spend / tot.sales), cur)}` : 'sem vendas no período', tot.pending > 0 ? `${int(tot.pending)} pendente(s)` : ''].filter(Boolean).join(' · ') },
                  { l: 'Connect rate', v: tot.clicks > 0 ? pct(tot.lpv / tot.clicks) : '—', icon: <MousePointerClick />, sub: `${int(tot.clicks)} cliques no link${tot.clicks > 0 ? ` · CPC ${money(Math.round(tot.spend / tot.clicks), cur)}` : ''}` },
                ].map((k) => (
                  <div key={k.l} className="p-4 sm:p-5">
                    <p className="flex items-center gap-2 text-[13px] font-medium text-muted"><span className="text-primary [&>svg]:h-4 [&>svg]:w-4" aria-hidden>{k.icon}</span>{k.l}</p>
                    {!q.data ? <Skeleton className="mt-2 h-7 w-24" /> : <p className={clsx('num mt-1.5 font-display text-[22px] font-bold leading-tight tracking-tight sm:text-2xl', k.tone)}>{k.v}</p>}
                    <p className="mt-1 truncate text-xs text-muted">{k.sub}</p>
                  </div>
                ))}
              </div>
              {tot.spend > 0 && (
                <div className="relative border-t border-border px-5 py-3">
                  <div className="flex items-center justify-between text-xs text-muted"><span>Investimento × receita</span><span className="num">{totRoas !== null ? `cada ${money(10 ** exponent(cur), cur)} investido voltou ${money(Math.round(totRoas * 10 ** exponent(cur)), cur)}` : ''}</span></div>
                  <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                    <div className="h-full bg-primary/50" style={{ width: `${(tot.spend / Math.max(tot.spend, tot.revenue)) * 100}%` }} />
                  </div>
                  <div className="mt-1.5 flex h-2.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                    <div className={clsx('h-full', profit >= 0 ? 'bg-ok' : 'bg-err')} style={{ width: `${(tot.revenue / Math.max(tot.spend, tot.revenue)) * 100}%` }} />
                  </div>
                  <div className="mt-1.5 flex gap-4 text-[11px] text-muted"><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary/50" />Investimento</span><span className="flex items-center gap-1.5"><span className={clsx('h-2 w-2 rounded-full', profit >= 0 ? 'bg-ok' : 'bg-err')} />Receita</span></div>
                </div>
              )}
            </section>

            {/* Destaques */}
            {q.data && all.length > 0 && (
              <div className="grid gap-4 md:grid-cols-3">
                <Highlight icon={<Trophy />} tone="ok" label="Melhor ROAS" empty="Nenhuma venda com gasto no período"
                  item={best && { name: best.r.name, kind, value: ratio(best.roas), detail: `${int(best.sales)} venda(s) · ${money(best.revenue, cur)}` }} />
                <Highlight icon={<ShoppingBag />} tone="primary" label="Mais vendas" empty="Sem vendas no período"
                  item={most && { name: most.r.name, kind, value: `${int(most.sales)} venda(s)`, detail: `${money(most.revenue, cur)} de receita` }} />
                <Highlight icon={<Flame />} tone="err" label="Gasto sem venda" empty="Tudo que gastou vendeu"
                  item={burning[0] && { name: burning[0].r.name, kind, value: money(burning[0].spend, cur), detail: burning.length > 1 ? `+${burning.length - 1} outra(s) sem venda` : 'nenhuma venda no período' }} />
              </div>
            )}

            {/* Barra de ferramentas */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Segmented label="Nível" value={level} onChange={(v) => { const n = new URLSearchParams(sp); n.set('nivel', v); if (v === 'campaign') n.delete('campanhas'); if (v !== 'ad') n.delete('conjuntos'); setSp(n, { replace: true }); setSelected(new Set()); }}
                  options={[{ value: 'campaign', label: 'Campanhas' }, { value: 'adset', label: 'Conjuntos' }, { value: 'ad', label: 'Anúncios' }]} />
                <Segmented label="Status" value={status} onChange={setStatus}
                  options={[{ value: 'all', label: `${fem ? 'Todas' : 'Todos'} (${all.length})` }, { value: 'active', label: `${fem ? 'Ativas' : 'Ativos'} (${counts.active})` }, { value: 'paused', label: `${fem ? 'Pausadas' : 'Pausados'} (${counts.paused})` }]} />
                <button type="button" onClick={() => setOnlySales((v) => !v)} aria-pressed={onlySales}
                  className={clsx('inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-[13px] font-medium transition',
                    onlySales ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border bg-surface-2 text-muted hover:text-fg')}>
                  <ShoppingBag className="h-3.5 w-3.5" aria-hidden />Só com vendas
                </button>
                {/* celular: ordenar rápido por vendas ou gasto (e as demais opções no seletor ao lado) */}
                <div role="radiogroup" aria-label="Ordenar campanhas" className="flex w-full gap-1 rounded-xl border border-border bg-surface p-1 md:hidden">
                  {([['sales', 'Mais vendas', ShoppingBag], ['spend', 'Maior gasto', Wallet]] as const).map(([k, label, Icon]) => (
                    <button key={k} type="button" role="radio" aria-checked={sort.key === k && sort.dir === -1} onClick={() => setSort({ key: k, dir: -1 })}
                      className={clsx('inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg text-[13px] font-semibold transition',
                        sort.key === k && sort.dir === -1 ? 'bg-[#2563eb] text-white shadow-[0_6px_16px_-8px_rgb(37_99_235/0.9)]' : 'text-muted hover:bg-surface-2 hover:text-fg')}>
                      <Icon className="h-4 w-4" aria-hidden />{label}
                    </button>
                  ))}
                </div>
                <div className="relative md:hidden">
                  <ArrowUpDown className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                  <select aria-label="Ordenar por" className="input h-10 w-auto cursor-pointer pl-9 pr-8"
                    value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [k, d] = e.target.value.split(':'); setSort({ key: k as SortKey, dir: Number(d) as 1 | -1 }); }}>
                    <option value="sales:-1">Mais vendas</option>
                    <option value="pending:-1">Mais pendentes</option>
                    <option value="revenue:-1">Maior receita</option>
                    <option value="roas:-1">Maior ROAS</option>
                    <option value="cpa:1">Menor CPA</option>
                    <option value="spend:-1">Maior gasto</option>
                    <option value="ctr:-1">Maior CTR</option>
                    <option value="cpc:1">Menor CPC</option>
                    <option value="uclicks:-1">Mais cliques únicos</option>
                    <option value="name:1">Nome (A–Z)</option>
                  </select>
                </div>
                {campaignIds && (
                  <button className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary ring-1 ring-inset ring-primary/25 hover:bg-primary/15"
                    onClick={() => { const n = new URLSearchParams(sp); n.delete('campanhas'); if (level !== 'ad') n.set('nivel', 'campaign'); setSp(n); }}>
                    Filtrado por {campaignIds.split(',').length} campanha(s) <X className="h-3.5 w-3.5" aria-label="Limpar filtro de campanhas" />
                  </button>
                )}
                {adsetIds && (
                  <button className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary ring-1 ring-inset ring-primary/25 hover:bg-primary/15"
                    onClick={() => { const n = new URLSearchParams(sp); n.delete('conjuntos'); setSp(n); }}>
                    Filtrado por {adsetIds.split(',').length} conjunto(s) <X className="h-3.5 w-3.5" aria-label="Limpar filtro de conjuntos" />
                  </button>
                )}
                {(selected.size > 0 || bulk) && (
                  <div className="flex w-full flex-wrap items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 md:w-auto">
                    <span className="text-[13px] font-semibold">{bulk ? `Duplicando ${bulk.done + 1 > bulk.total ? bulk.total : bulk.done + 1} de ${bulk.total}…` : `${int(selected.size)} selecionad${fem ? 'a' : 'o'}(s)`}</span>
                    {s.can('admin') && (
                      <ConfirmButton size="sm" variant="primary" icon={<Copy className="h-4 w-4" />} loading={!!bulk || checkingPixel === 'bulk'} disabled={!!bulk || !!checkingPixel}
                        title={`Duplicar ${selected.size} ${noun(selected.size)}?`}
                        description={level === 'ad'
                          ? 'Cada anúncio ganha uma cópia no mesmo conjunto, com o mesmo post (curtidas e comentários juntos). As cópias já nascem ativas.'
                          : `Cada ${noun(1)} ganha uma cópia com os mesmos ${level === 'campaign' ? 'conjuntos e anúncios' : 'anúncios'}. As cópias já nascem ativas e começam a gastar.`}
                        confirmLabel="Duplicar" onConfirm={() => { void askDuplicate([...selected], () => { void duplicateSelected(); }); }}>
                        Duplicar {selected.size > 1 ? `as ${selected.size}` : ''}
                      </ConfirmButton>
                    )}
                    {s.can('admin') && !bulk && (
                      <Button size="sm" icon={<Repeat className="h-4 w-4" />} loading={checkingPixel === 'bulk'} onClick={() => { void duplicateWithPixel([...selected]); }}>
                        Duplicar com outro pixel
                      </Button>
                    )}
                    {s.can('admin') && !bulk && (
                      <Button size="sm" icon={<Send className="h-4 w-4" />} onClick={() => setCopyIds([...selected])}>
                        Copiar para outra conta
                      </Button>
                    )}
                    {level === 'campaign' && !bulk && (
                      <Button size="sm" onClick={() => { const n = new URLSearchParams(sp); n.set('nivel', 'adset'); n.set('campanhas', [...selected].join(',')); setSp(n); setSelected(new Set()); }}>
                        Ver conjuntos
                      </Button>
                    )}
                    {level !== 'ad' && !bulk && (
                      <Button size="sm" onClick={() => { const n = new URLSearchParams(sp); n.set('nivel', 'ad'); n.set(level === 'campaign' ? 'campanhas' : 'conjuntos', [...selected].join(',')); setSp(n); setSelected(new Set()); }}>
                        Ver anúncios
                      </Button>
                    )}
                    {!bulk && <button type="button" onClick={() => setSelected(new Set())} className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted hover:bg-surface-2 hover:text-fg"><X className="h-3.5 w-3.5" aria-hidden />Limpar</button>}
                  </div>
                )}
              </div>
              <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                <div className="relative min-w-0 flex-1 sm:w-56 sm:flex-none">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
                  <Input aria-label={`Buscar ${noun(1)}`} placeholder={`Buscar ${noun(1)}…`} className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                <Segmented label="Fonte de vendas" value={source} onChange={setSource} options={[{ value: 'tracked', label: 'Rastreadas' }, { value: 'meta', label: 'Meta' }]} />
                <span className="cursor-help text-subtle transition hover:text-muted" tabIndex={0}
                  title={'Rastreadas: vendas aprovadas pelo gateway no período (dia da aprovação), ligadas à campanha pelas UTMs. Reembolsos saem. É o dinheiro que entrou.\n\nMeta: compras que a Meta atribui ao anúncio pelo modelo dela — janela de 7 dias após o clique e 1 dia após a visualização (inclui quem viu e não clicou), contadas no dia do clique/impressão, com estimativas para iPhone e outros aparelhos. Reembolsos não saem.\n\nPor isso os números não batem 1 a 1: use Rastreadas para o resultado real e Meta para ver o que o algoritmo está otimizando.'}>
                  <Info className="h-4 w-4" aria-label="Diferença entre vendas rastreadas e da Meta" />
                </span>
              </div>
            </div>

            {/* Lista */}
            <div className="card overflow-hidden">
              {!q.data ? <div className="space-y-2 p-4">{slow && <p role="status" className="pb-1 text-sm text-muted">A Meta está montando a lista deste período. Pode levar alguns segundos.</p>}{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
                : rows.length === 0 ? <EmptyState icon={<Megaphone />} title={all.length ? 'Nada encontrado' : 'Nenhum resultado no período'} description={all.length ? 'Ajuste a busca ou o filtro de status.' : `Não há ${noun(2)} com dados para o período selecionado.`} />
                : (
                  <>
                    {/* celular: cartões (só um dos dois formatos é montado: o escondido pesava no celular) */}
                    {!wide && <ul className="divide-y divide-border">
                      {shown.map(({ r, sales, pending, revenue, spend, roas, cpa, cpc, active }) => (
                        <li key={r.id} className={clsx('p-4', spend > 0 && sales === 0 && 'bg-err/[0.03]', selected.has(r.id) && 'bg-primary/[0.05]')}>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="flex items-center gap-2 font-semibold">
                                <input type="checkbox" aria-label={`Selecionar ${hideNames ? alias(kind, r.name) : r.name}`} className="h-5 w-5 shrink-0 accent-[rgb(var(--primary))]" checked={selected.has(r.id)} disabled={!!bulk}
                                  onChange={(e) => toggle(r.id, e.target.checked)} />
                                {canDrill ? <button className="min-w-0 truncate text-left hover:text-primary" onClick={() => drill(r.id)}><Name kind={kind} value={r.name} /></button> : <Name kind={kind} value={r.name} className="min-w-0 truncate" />}
                              </p>
                              <p className="ml-7 truncate text-xs text-muted">
                                <span className={active ? 'text-ok' : ''}>{active ? (fem ? 'Ativa' : 'Ativo') : (fem ? 'Pausada' : 'Pausado')}</span>{heldBy(r, active)} {parentLine(r)}
                              </p>
                            </div>
                            <RoasPill roas={roas} />
                          </div>
                          <dl className="mt-3 grid grid-cols-2 gap-2 text-center min-[400px]:grid-cols-4">
                            {([['Gasto', money(spend, cur)], ['CPA', cpa !== null ? money(Math.round(cpa), cur) : '—'], ['Vendas', <>{int(sales)}{pending > 0 && <span className="ml-1 text-[11px] font-medium text-warn">+{int(pending)} pend.</span>}</>], ['Receita', money(revenue, cur)]] as const).map(([l, v]) => (
                              <div key={l} className="min-w-0 rounded-xl bg-surface-2/60 px-1.5 py-2"><dt className="text-[11px] text-muted">{l}</dt><dd className="num mt-0.5 truncate text-[13px] font-semibold">{v}</dd></div>
                            ))}
                          </dl>
                          <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted">{actions(r, active)}<span className="flex items-center gap-1">{budget(r)}</span></div>
                          <div className="mt-2 text-xs text-muted">
                            <span>CTR {pct(r.ctr / 100, 2)} · CPC {cpc !== null ? money(Math.round(cpc), cur) : '—'} · {int(r.uniqueLinkClicks ?? 0)} cliques únicos</span>
                          </div>
                        </li>
                      ))}
                    </ul>}

                    {/* computador: tabela */}
                    {wide && <div className="overflow-x-auto">
                      <table className="table-base min-w-[1120px] [&_td]:px-3 [&_th]:px-3 [&_th]:whitespace-nowrap">
                        <thead><tr>
                          <th className="w-10">
                            <input type="checkbox" aria-label={`Selecionar tod${fem ? 'as' : 'os'} da lista`} className="h-4 w-4 accent-[rgb(var(--primary))]" disabled={!!bulk}
                              checked={shown.length > 0 && shown.every((x) => selected.has(x.r.id))}
                              ref={(el) => { if (el) el.indeterminate = shown.some((x) => selected.has(x.r.id)) && !shown.every((x) => selected.has(x.r.id)); }}
                              onChange={(e) => setSelected(e.target.checked ? new Set(shown.map((x) => x.r.id)) : new Set())} />
                          </th>
                          {header('name', level === 'campaign' ? 'Campanha' : level === 'adset' ? 'Conjunto' : 'Anúncio', false)}
                          <th>Orçamento</th>
                          {header('spend', 'Gasto')}{header('cpa', 'CPA')}{header('sales', 'Vendas')}{header('pending', 'Pendentes')}{header('revenue', 'Receita')}{header('roas', 'ROAS')}
                          {header('ctr', 'CTR')}{header('cpc', 'CPC')}{header('uclicks', 'Únicos')}<th className="text-right">Connect</th>
                        </tr></thead>
                        <tbody>
                          {shown.map(({ r, sales, pending, pendingRevenue, revenue, spend, roas, cpa, cpc, active }) => (
                            <tr key={r.id} className={clsx('group', spend > 0 && sales === 0 && 'bg-err/[0.03]', selected.has(r.id) && 'bg-primary/[0.05]')}>
                              <td><input type="checkbox" aria-label={`Selecionar ${hideNames ? alias(kind, r.name) : r.name}`} className="h-4 w-4 accent-[rgb(var(--primary))]" checked={selected.has(r.id)} disabled={!!bulk}
                                onChange={(e) => toggle(r.id, e.target.checked)} /></td>
                              <td className="max-w-[230px] xl:max-w-[260px] 2xl:max-w-[440px]">
                                <div className="flex items-center gap-2.5">
                                  <span className={clsx('h-8 w-1 shrink-0 rounded-full', roasTier(roas).bar)} aria-hidden />
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      {canDrill
                                        ? <button className="min-w-0 truncate text-left font-semibold transition hover:text-primary" title={hideNames ? alias(kind, r.name) : r.name} onClick={() => drill(r.id)}><Name kind={kind} value={r.name} /></button>
                                        : <span className="min-w-0 truncate font-semibold" title={hideNames ? alias(kind, r.name) : r.name}><Name kind={kind} value={r.name} /></span>}
                                    </div>
                                    <div className="mt-1.5 flex items-center gap-2 text-xs text-muted">
                                      {actions(r, active)}
                                      <p className="flex min-w-0 items-center gap-1.5 truncate"><span className={clsx('inline-flex items-center gap-1', active ? 'text-ok' : '')}><span className={clsx('h-1.5 w-1.5 rounded-full', active ? 'bg-ok' : 'bg-subtle')} />{active ? (fem ? 'Ativa' : 'Ativo') : (fem ? 'Pausada' : 'Pausado')}</span>{heldBy(r, active)}
                                      {parentLine(r)}</p>
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="whitespace-nowrap">{budget(r)}</td>
                              <td className="text-right">
                                <p className="num">{money(spend, cur)}</p>
                                <div className="ml-auto mt-1 h-1 w-20 overflow-hidden rounded-full bg-surface-3" title={`${pct(tot.spend > 0 ? spend / tot.spend : 0)} do gasto`}>
                                  <div className="h-full rounded-full bg-primary/60" style={{ width: `${(spend / maxSpend) * 100}%` }} />
                                </div>
                              </td>
                              <td className="num text-right">{cpa !== null ? money(Math.round(cpa), cur) : '—'}</td>
                              <td className="num text-right font-semibold">{int(sales)}</td>
                              <td className="num text-right" title={pending > 0 ? `${int(pending)} Pix/boleto gerado(s) e ainda não pago(s) · ${money(pendingRevenue, cur)}` : 'Nenhum Pix/boleto aguardando pagamento'}>
                                {pending > 0 ? <span className="inline-flex items-center gap-1 text-warn"><Clock className="h-3.5 w-3.5" aria-hidden />{int(pending)}</span> : <span className="text-subtle">0</span>}
                              </td>
                              <td className="num text-right">{money(revenue, cur)}</td>
                              <td className="text-right"><RoasPill roas={roas} /></td>
                              <td className="num text-right">{pct(r.ctr / 100, 2)}</td>
                              <td className="num text-right" title="Custo por clique no link (gasto ÷ cliques no link)">{cpc !== null ? money(Math.round(cpc), cur) : '—'}</td>
                              <td className="num text-right" title={`Cliques únicos no link (pessoas). ${int(r.linkClicks)} cliques no link no total`}>{int(r.uniqueLinkClicks ?? 0)}</td>
                              <td className="num text-right">{r.linkClicks > 0 ? pct(r.landingPageViews / r.linkClicks) : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="bg-surface-2/60 font-semibold">
                            <td className="border-t border-border px-4 py-3" />
                            <td className="border-t border-border px-4 py-3">Total ({int(rows.length)})</td>
                            <td className="border-t border-border px-4 py-3" />
                            <td className="num border-t border-border px-4 py-3 text-right">{money(tot.spend, cur)}</td>
                            <td className="num border-t border-border px-4 py-3 text-right">{tot.sales > 0 ? money(Math.round(tot.spend / tot.sales), cur) : '—'}</td>
                            <td className="num border-t border-border px-4 py-3 text-right">{int(tot.sales)}</td>
                            <td className="num border-t border-border px-4 py-3 text-right" title={`${money(tot.pendingRevenue, cur)} aguardando pagamento`}>{int(tot.pending)}</td>
                            <td className="num border-t border-border px-4 py-3 text-right">{money(tot.revenue, cur)}</td>
                            <td className="border-t border-border px-4 py-3 text-right"><RoasPill roas={totRoas} /></td>
                            <td className="border-t border-border px-4 py-3" />
                            <td className="num border-t border-border px-4 py-3 text-right">{tot.clicks > 0 ? money(Math.round(tot.spend / tot.clicks), cur) : '—'}</td>
                            <td className="num border-t border-border px-4 py-3 text-right" title="Soma das linhas: a mesma pessoa pode ter clicado em mais de uma">{int(tot.uclicks)}</td>
                            <td className="num border-t border-border px-4 py-3 text-right">{tot.clicks > 0 ? pct(tot.lpv / tot.clicks) : '—'}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>}
                    {rows.length > shown.length && (
                      <div className="flex flex-wrap items-center justify-center gap-3 border-t border-border p-4">
                        <p className="text-xs text-muted">Mostrando {int(shown.length)} de {int(rows.length)}</p>
                        <Button size="sm" onClick={() => setLimit((n) => n + PAGE)}>Mostrar mais {int(Math.min(PAGE, rows.length - shown.length))}</Button>
                      </div>
                    )}
                  </>
                )}
            </div>
            {source === 'tracked' && q.data?.unattributed && q.data.unattributed.sales > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-border-strong bg-surface-2/40 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-semibold">Sem campanha identificada: {int(q.data.unattributed.sales)} venda{q.data.unattributed.sales === 1 ? '' : 's'} · <span className="num">{money(Number(q.data.unattributed.revenueMinor), cur)}</span></p>
                  <p className="text-xs text-muted">
                    {q.data.unattributed.noUtm > 0 && <>{int(q.data.unattributed.noUtm)} sem UTM (orgânico, link direto ou UTM perdida no caminho). </>}
                    {q.data.unattributed.unknownCampaign > 0 && <>{int(q.data.unattributed.unknownCampaign)} com UTM de {noun(1)} que não está nesta conta (outra conta de anúncios, nome trocado ou excluída). </>}
                    Somadas às campanhas, dão o faturamento total do Resumo.
                    {(q.data.unattributed.pending ?? 0) > 0 && <> Além disso, {int(q.data.unattributed.pending!)} pendente(s) sem campanha.</>}
                  </p>
                </div>
                <p className="num shrink-0 text-right text-sm">Total geral: <strong>{money(tot.revenue + Number(q.data.unattributed.revenueMinor), cur)}</strong></p>
              </div>
            )}
            <p className="text-xs text-muted">Faixa vermelha: gasto sem vendas {source === 'tracked' ? 'rastreadas' : 'atribuídas'}. Vendas rastreadas são casadas quando utm_campaign/content/term/medium/id contém o nome ou o ID {fem ? 'da' : 'do'} {noun(1)}{level === 'ad' ? ' (anúncio: utm_content = {{ad.name}} ou {{ad.id}})' : ''}. ROAS: <span className="text-err">abaixo de 1 = prejuízo</span>, 1–2 no limite, 2 ou mais lucrativo.</p>
          </div>
        )}
    </>
  );
}

function Highlight({ icon, tone, label, item, empty }: {
  icon: ReactNode; tone: 'ok' | 'primary' | 'err'; label: string; empty: string;
  item: { name: string; kind: 'campanha' | 'conjunto' | 'anuncio'; value: string; detail: string } | undefined | false;
}) {
  const toneCls = { ok: 'bg-ok/10 text-ok', primary: 'bg-primary/10 text-primary', err: 'bg-err/10 text-err' }[tone];
  return (
    <div className="card card-interactive flex items-start gap-3.5 p-4">
      <span className={clsx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl [&>svg]:h-5 [&>svg]:w-5', toneCls)} aria-hidden>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted">{label}</p>
        {item ? (
          <>
            <p className="mt-1 truncate font-semibold"><Name kind={item.kind} value={item.name} /></p>
            <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-sm"><span className={clsx('num font-display text-lg font-bold', tone === 'err' ? 'text-err' : tone === 'ok' ? 'text-ok' : 'text-fg')}>{item.value}</span><span className="text-xs text-muted">{item.detail}</span></p>
          </>
        ) : <p className="mt-1 text-sm text-muted">{empty}</p>}
      </div>
    </div>
  );
}

/** Orçamento editável na própria linha: clica, digita, Enter (ou OK) salva; Esc cancela. */
function InlineBudget({ budget, editable, label, onSave }: { budget: NonNullable<Row['budget']>; editable: boolean; label: string; onSave: (amount: string) => Promise<unknown> }) {
  const cur = budget.currency;
  const initial = minorToNumber(budget.amountMinor, cur).toFixed(exponent(cur)).replace('.', ',');
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initial);
  const [shown, setShown] = useState(budget.amountMinor); // mostra o novo valor na hora, antes da Meta recarregar
  const [busy, setBusy] = useState(false);
  const suffix = budget.type === 'daily' ? '/dia' : 'total';
  const save = async () => {
    const v = value.trim();
    if (!v || v === initial) { setEditing(false); return; }
    setBusy(true);
    try {
      const r = (await onSave(v)) as { amountMinor?: string } | undefined;
      if (r?.amountMinor) setShown(r.amountMinor);
      setEditing(false);
    } catch { /* o aviso de erro já aparece; continua editando */ } finally { setBusy(false); }
  };
  if (!editing) {
    return (
      <button type="button" disabled={!editable} onClick={() => { setValue(initial); setEditing(true); }} title={editable ? 'Clique para alterar o orçamento' : undefined}
        aria-label={editable ? `Orçamento de ${label}: ${money(shown, cur)} ${suffix}. Clique para alterar` : undefined}
        className="group inline-flex items-center gap-1.5 rounded-lg px-2 py-1 ring-1 ring-inset ring-transparent transition enabled:hover:bg-surface-2 enabled:hover:ring-border">
        <span className="num font-medium">{money(shown, cur)}</span>
        <span className="text-xs text-muted">{suffix}</span>
        {editable && <Pencil className="h-3 w-3 text-muted opacity-60 transition group-hover:opacity-100" aria-hidden />}
      </button>
    );
  }
  return (
    <form className="inline-flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="relative">
        <span className="sr-only">Novo orçamento {budget.type === 'daily' ? 'diário' : 'total'} de {label} ({cur})</span>
        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted">{cur === 'BRL' ? 'R$' : cur}</span>
        <input autoFocus inputMode="decimal" value={value} disabled={busy} onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setEditing(false); } }}
          className="num h-8 w-[118px] rounded-lg border border-primary bg-surface pl-9 pr-2 text-right text-base font-medium outline-none ring-4 ring-primary/15 sm:text-sm" />
      </label>
      <button type="submit" disabled={busy} aria-label="Salvar orçamento" title="Salvar (Enter)"
        className="inline-flex h-8 items-center justify-center rounded-lg bg-[#2563eb] px-2.5 text-xs font-bold text-white transition hover:brightness-110 disabled:opacity-60">
        {busy ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : 'OK'}
      </button>
      <button type="button" onClick={() => setEditing(false)} aria-label="Cancelar" title="Cancelar (Esc)" className="flex h-8 w-7 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" /></button>
    </form>
  );
}
