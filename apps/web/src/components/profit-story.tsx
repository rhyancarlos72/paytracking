import { useQuery } from '@tanstack/react-query';
import { Download, Share2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { get } from '../lib/api';
import { money } from '../lib/format';
import { useToast } from './toast';
import { Button, Callout, Modal, Segmented, Select, Skeleton, Switch } from './ui';

export type MonthRow = {
  month: string; since: string; until: string; partial: boolean; tracking: 'none' | 'started' | 'full'; days: number; sales: number;
  revenueMinor: string; netMinor: string; spendMinor: string | null; profitMinor: string | null; roas: number | null;
};
export type Monthly = {
  currency: string; orgName: string; metaConnected: boolean; feeEstimatePct: number; months: MonthRow[]; firstSale: string | null; closedMonths: number;
  avgRevenueMinor: string | null; avgProfitMinor: string | null; avgSpendMinor: string | null;
};

const W = 1080;
const H = 1920;
const FONT = '"Outfit Variable", Outfit, system-ui, sans-serif';
const C = {
  bg1: '#070B18', bg2: '#0D1A3A', glow: 'rgba(59,130,246,0.38)', glow2: 'rgba(16,185,129,0.20)',
  text: '#F8FAFC', muted: '#94A3B8', faint: '#64748B', line: 'rgba(148,163,184,0.16)', card: 'rgba(15,23,42,0.72)', cardLine: 'rgba(148,163,184,0.20)',
  blue: '#60A5FA', blueDeep: '#2563EB', green: '#34D399', greenDeep: '#059669', red: '#F87171',
};
const MONTH_LONG = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const MONTH_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const mIdx = (ym: string) => Number(ym.slice(5, 7)) - 1;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface StoryOptions { focus: string; hideValues: boolean; includeCurrent: boolean }

/** Lucro do mês (ou líquido quando a Meta não está conectada). */
const profitOf = (m: MonthRow, meta: boolean) => Number(meta ? m.profitMinor ?? 0 : m.netMinor);

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number | [number, number, number, number]) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

function fitText(g: CanvasRenderingContext2D, text: string, weight: number, maxSize: number, maxWidth: number) {
  let size = maxSize;
  do { g.font = `${weight} ${size}px ${FONT}`; size -= 4; } while (g.measureText(text).width > maxWidth && size > 24);
  return size + 4;
}

function pill(g: CanvasRenderingContext2D, x: number, y: number, text: string, fg: string, bg: string, size = 26) {
  g.font = `700 ${size}px ${FONT}`;
  const w = g.measureText(text).width + size * 1.1;
  const h = size * 1.6;
  roundRect(g, x, y - h / 2, w, h, h / 2);
  g.fillStyle = bg; g.fill();
  g.fillStyle = fg; g.textBaseline = 'middle'; g.textAlign = 'left';
  g.fillText(text, x + size * 0.55, y + 1);
  g.textBaseline = 'alphabetic';
  return w;
}

function deltaText(cur: number, prev: number): { text: string; up: boolean } | null {
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  const d = (cur - prev) / Math.abs(prev);
  return { text: `${d >= 0 ? '▲' : '▼'} ${Math.abs(d * 100).toFixed(0)}%`, up: d >= 0 };
}

/** Desenha o story (1080×1920) no canvas. Pura: só depende dos dados e das opções. */
export function drawStory(g: CanvasRenderingContext2D, data: Monthly, opt: StoryOptions) {
  const cur = data.currency;
  const meta = data.metaConnected;
  const rows = data.months.filter((m) => opt.includeCurrent || !m.partial);
  const fmt = (minor: number | string | null) => (opt.hideValues ? money(0, cur).replace(/[\d.,]+/, '•••••') : money(minor ?? 0, cur));
  const fmtShort = (minor: number) => (opt.hideValues ? '' : money(minor, cur, { compact: true }));

  // fundo
  const bg = g.createLinearGradient(0, 0, W * 0.4, H);
  bg.addColorStop(0, C.bg2); bg.addColorStop(0.55, C.bg1); bg.addColorStop(1, '#050811');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  for (const [x, y, r, col] of [[W * 0.95, 160, 720, C.glow], [-80, H * 0.62, 760, C.glow2]] as const) {
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, col); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(0, 0, W, H);
  }
  // grade sutil
  g.strokeStyle = 'rgba(148,163,184,0.05)'; g.lineWidth = 1;
  for (let x = 0; x <= W; x += 90) { g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, H); g.stroke(); }

  const L = 72; const R = W - 72;

  // topo: marca + período
  g.fillStyle = C.blueDeep; roundRect(g, L, 128, 52, 52, 14); g.fill();
  g.fillStyle = '#fff'; g.font = `800 30px ${FONT}`; g.textAlign = 'center'; g.fillText('P', L + 26, 165);
  g.textAlign = 'left'; g.fillStyle = C.text; g.font = `700 32px ${FONT}`; g.fillText('PayTracking', L + 70, 165);
  const first = rows[0]; const last = rows[rows.length - 1];
  if (first && last) {
    g.textAlign = 'right'; g.fillStyle = C.muted; g.font = `500 28px ${FONT}`;
    g.fillText(`${MONTH_SHORT[mIdx(first.month)]} ${first.month.slice(2, 4)} – ${MONTH_SHORT[mIdx(last.month)]} ${last.month.slice(2, 4)}`, R, 164);
  }

  // herói: média de lucro mensal (meses fechados)
  const closed = data.months.filter((m) => !m.partial && m.tracking === 'full' && m.sales > 0);
  const now = data.months.find((m) => m.partial);
  // sem mês fechado completo ainda: mostra o mês atual até hoje
  const avg = closed.length ? closed.reduce((a, m) => a + profitOf(m, meta), 0) / closed.length : now ? profitOf(now, meta) : 0;
  g.textAlign = 'left'; g.fillStyle = C.muted; g.font = `500 44px ${FONT}`;
  g.fillText(!closed.length && now ? `${meta ? 'Meu lucro' : 'Meu líquido'} em ${MONTH_LONG[mIdx(now.month)]} até agora`
    : meta ? 'Minha média de lucro mensal' : 'Minha média mensal (líquido)', L, 330);
  const hero = fmt(avg);
  const heroSize = fitText(g, hero, 800, 168, R - L);
  const hg = g.createLinearGradient(L, 360, R, 520);
  hg.addColorStop(0, avg >= 0 ? '#6EE7B7' : '#FCA5A5'); hg.addColorStop(1, avg >= 0 ? C.green : C.red);
  g.fillStyle = hg; g.font = `800 ${heroSize}px ${FONT}`;
  g.fillText(hero, L - 4, 330 + heroSize * 1.02);
  g.fillStyle = C.faint; g.font = `500 30px ${FONT}`;
  const avgRev = closed.length ? closed.reduce((a, m) => a + Number(m.revenueMinor), 0) / closed.length : 0;
  g.fillText(closed.length
    ? `${closed.length} ${closed.length === 1 ? 'mês fechado' : 'meses fechados'} · faturamento médio ${fmt(avgRev)}`
    : now ? `${now.sales.toLocaleString('pt-BR')} vendas · faturamento ${fmt(now.revenueMinor)}` : 'ainda sem vendas', L, 330 + heroSize * 1.02 + 62);

  // cartão do mês em destaque
  const fi = data.months.findIndex((m) => m.month === opt.focus);
  const fm = data.months[fi];
  const pm0 = fi > 0 ? data.months[fi - 1] : undefined;
  // comparar com um mês que o rastreio pegou pela metade engana — sem comparação
  const pm = fm?.tracking === 'full' && pm0?.tracking === 'full' ? pm0 : undefined;
  const cardY = 610; const cardH = 500;
  roundRect(g, L, cardY, R - L, cardH, 40);
  g.fillStyle = C.card; g.fill(); g.strokeStyle = C.cardLine; g.lineWidth = 2; g.stroke();
  if (fm) {
    g.fillStyle = C.text; g.font = `700 44px ${FONT}`; g.textAlign = 'left';
    const title = `${cap(MONTH_LONG[mIdx(fm.month)]!)} ${fm.month.slice(0, 4)}`;
    g.fillText(title, L + 48, cardY + 84);
    const tw = g.measureText(title).width;
    if (fm.partial) pill(g, L + 48 + tw + 20, cardY + 70, `até dia ${Number(fm.until.slice(8))}`, '#BFDBFE', 'rgba(59,130,246,0.22)', 24);
    else if (fm.tracking === 'started' && data.firstSale) pill(g, L + 48 + tw + 20, cardY + 70, `desde dia ${Number(data.firstSale.slice(8))}`, '#FDE68A', 'rgba(245,158,11,0.20)', 24);
    if (pm) { g.fillStyle = C.faint; g.font = `500 26px ${FONT}`; g.textAlign = 'right'; g.fillText(`vs. ${MONTH_LONG[mIdx(pm.month)]}`, R - 48, cardY + 82); }

    const cells: Array<{ label: string; value: string; d: ReturnType<typeof deltaText>; color: string; goodUp?: boolean }> = [
      { label: 'Faturamento', value: fmt(fm.revenueMinor), d: pm ? deltaText(Number(fm.revenueMinor), Number(pm.revenueMinor)) : null, color: C.text },
      { label: meta ? 'Lucro' : 'Líquido', value: fmt(profitOf(fm, meta)), d: pm ? deltaText(profitOf(fm, meta), profitOf(pm, meta)) : null, color: profitOf(fm, meta) >= 0 ? C.green : C.red },
      meta
        ? { label: 'Investido em ads', value: fmt(fm.spendMinor), d: pm ? deltaText(Number(fm.spendMinor ?? 0), Number(pm.spendMinor ?? 0)) : null, color: C.text, goodUp: false }
        : { label: 'Ticket médio', value: fmt(fm.sales ? Math.round(Number(fm.revenueMinor) / fm.sales) : 0), d: null, color: C.text },
      { label: meta ? 'ROAS · vendas' : 'Vendas', value: meta ? `${fm.roas !== null ? fm.roas.toFixed(2).replace('.', ',') + 'x' : '—'} · ${fm.sales}` : String(fm.sales), d: pm ? deltaText(fm.sales, pm.sales) : null, color: C.text },
    ];
    const colW = (R - L - 96) / 2;
    cells.forEach((c, i) => {
      const x = L + 48 + (i % 2) * colW;
      const y = cardY + 165 + Math.floor(i / 2) * 185;
      g.textAlign = 'left'; g.fillStyle = C.muted; g.font = `500 28px ${FONT}`; g.fillText(c.label, x, y);
      const size = fitText(g, c.value, 800, 58, colW - 24);
      g.fillStyle = c.color; g.font = `800 ${size}px ${FONT}`; g.fillText(c.value, x, y + 66);
      if (c.d && !(fm.partial)) {
        const good = c.goodUp === false ? !c.d.up : c.d.up;
        pill(g, x, y + 108, c.d.text, good ? '#A7F3D0' : '#FECACA', good ? 'rgba(16,185,129,0.18)' : 'rgba(248,113,113,0.18)', 23);
      }
    });
    if (fm.partial) { g.fillStyle = C.faint; g.font = `500 24px ${FONT}`; g.textAlign = 'left'; g.fillText('mês em andamento — comparação só no fechamento', L + 48, cardY + cardH - 30); }
  }

  // gráfico: faturamento × lucro por mês
  const chY = 1190; const chBottom = 1530;
  g.textAlign = 'left'; g.fillStyle = C.text; g.font = `700 36px ${FONT}`;
  g.fillText(meta ? 'Faturamento × lucro' : 'Faturamento × líquido', L, chY);
  // legenda
  let lx = R;
  g.font = `500 26px ${FONT}`; g.textAlign = 'right';
  for (const [label, col] of [[meta ? 'Lucro' : 'Líquido', C.green], ['Faturamento', C.blue]] as const) {
    g.fillStyle = C.muted; g.fillText(label, lx, chY - 2);
    lx -= g.measureText(label).width + 14;
    g.fillStyle = col; roundRect(g, lx - 20, chY - 22, 20, 20, 5); g.fill();
    lx -= 48;
  }
  const top = chY + 80;
  const maxV = Math.max(1, ...rows.map((m) => Math.max(Number(m.revenueMinor), profitOf(m, meta))));
  const minV = Math.min(0, ...rows.map((m) => profitOf(m, meta)));
  const span = maxV - minV;
  const yOf = (v: number) => chBottom - ((v - minV) / span) * (chBottom - top);
  const zeroY = yOf(0);
  g.strokeStyle = C.line; g.lineWidth = 2; g.beginPath(); g.moveTo(L, zeroY); g.lineTo(R, zeroY); g.stroke();
  const slot = (R - L) / Math.max(rows.length, 1);
  const barW = Math.min(46, slot * 0.3);
  const gap = 4;
  const best = rows.reduce<MonthRow | null>((b, m) => (!b || profitOf(m, meta) > profitOf(b, meta) ? m : b), null);
  rows.forEach((m, i) => {
    const cx = L + slot * i + slot / 2;
    const rev = Number(m.revenueMinor); const pr = profitOf(m, meta);
    const focus = m.month === opt.focus;
    // faturamento
    const ry = yOf(rev);
    const rgB = g.createLinearGradient(0, ry, 0, zeroY);
    rgB.addColorStop(0, focus ? C.blue : 'rgba(96,165,250,0.55)'); rgB.addColorStop(1, focus ? 'rgba(37,99,235,0.85)' : 'rgba(37,99,235,0.35)');
    g.fillStyle = rgB;
    if (zeroY - ry > 1) { roundRect(g, cx - barW - gap / 2, ry, barW, zeroY - ry, [10, 10, 0, 0]); g.fill(); }
    // lucro
    const py = yOf(pr);
    const pos = pr >= 0;
    const pg = g.createLinearGradient(0, Math.min(py, zeroY), 0, Math.max(py, zeroY));
    const pc = pos ? [focus ? '#6EE7B7' : 'rgba(52,211,153,0.6)', focus ? C.greenDeep : 'rgba(5,150,105,0.4)'] : [C.red, 'rgba(248,113,113,0.5)'];
    pg.addColorStop(0, pc[0]!); pg.addColorStop(1, pc[1]!);
    g.fillStyle = pg;
    const h = Math.abs(zeroY - py);
    if (h > 1) { roundRect(g, cx + gap / 2, pos ? py : zeroY, barW, h, pos ? [10, 10, 0, 0] : [0, 0, 10, 10]); g.fill(); }
    if (m.partial) {
      g.setLineDash([8, 8]); g.strokeStyle = 'rgba(148,163,184,0.5)'; g.lineWidth = 2;
      roundRect(g, cx - barW - gap / 2 - 8, Math.min(ry, py) - 8, barW * 2 + gap + 16, zeroY - Math.min(ry, py) + 8, 14); g.stroke(); g.setLineDash([]);
    }
    // rótulo do lucro
    const lbl = fmtShort(pr);
    if (lbl && (focus || m === best || rows.length <= 6)) {
      g.textAlign = 'center'; g.fillStyle = pr >= 0 ? (focus ? '#6EE7B7' : C.green) : C.red; g.font = `${focus ? 700 : 600} ${rows.length > 8 ? 20 : 24}px ${FONT}`;
      g.fillText(lbl, cx, Math.min(ry, py) - (m.partial ? 22 : 14));
    }
    // mês
    g.textAlign = 'center'; g.fillStyle = focus ? C.text : C.muted; g.font = `${focus ? 700 : 500} ${rows.length > 8 ? 24 : 28}px ${FONT}`;
    g.fillText(MONTH_SHORT[mIdx(m.month)]! + (m.partial ? '*' : m.tracking === 'started' ? '¹' : ''), cx, Math.max(zeroY, chBottom) + 44);
  });

  // destaques
  const total = rows.reduce((a, m) => a + profitOf(m, meta), 0);
  const hy = 1690;
  g.textAlign = 'left';
  const boxW = (R - L - 24) / 2;
  const boxes: Array<[string, string, string]> = [
    ['Melhor mês', best ? `${cap(MONTH_LONG[mIdx(best.month)]!)}` : '—', best ? fmt(profitOf(best, meta)) : ''],
    [meta ? 'Lucro no período' : 'Líquido no período', fmt(total), `${rows.reduce((a, m) => a + m.sales, 0).toLocaleString('pt-BR')} vendas`],
  ];
  boxes.forEach(([label, big, small], i) => {
    const x = L + i * (boxW + 24);
    roundRect(g, x, hy - 70, boxW, 170, 28); g.fillStyle = 'rgba(15,23,42,0.6)'; g.fill(); g.strokeStyle = C.cardLine; g.lineWidth = 2; g.stroke();
    g.fillStyle = C.muted; g.font = `500 24px ${FONT}`; g.fillText(label, x + 30, hy - 26);
    const s = fitText(g, big, 800, 44, boxW - 60);
    g.fillStyle = i === 0 ? C.text : (total >= 0 ? C.green : C.red); g.font = `800 ${s}px ${FONT}`; g.fillText(big, x + 30, hy + 26);
    g.fillStyle = C.faint; g.font = `500 24px ${FONT}`; g.fillText(small, x + 30, hy + 70);
  });

  // rodapé
  g.textAlign = 'center'; g.fillStyle = C.faint; g.font = `500 24px ${FONT}`;
  const started = rows.find((m) => m.tracking === 'started');
  const note = [rows.some((m) => m.partial) ? '* mês em andamento' : '', started && data.firstSale ? `¹ ${MONTH_SHORT[mIdx(started.month)]}: rastreado a partir do dia ${Number(data.firstSale.slice(8))}` : '', meta ? 'lucro = líquido − anúncios' : ''].filter(Boolean).join(' · ');
  if (note) g.fillText(note, W / 2, 1838);
  g.fillStyle = 'rgba(148,163,184,0.55)'; g.font = `600 24px ${FONT}`;
  g.fillText('paytracking.com.br', W / 2, 1878);
}

/** Modal: gera a imagem do mês (story 1080×1920) com faturamento, lucro e comparativos — baixar ou compartilhar. */
export function ProfitStoryModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [months, setMonths] = useState<'3' | '6' | '12'>('6');
  const [hideValues, setHideValues] = useState(false);
  const [includeCurrent, setIncludeCurrent] = useState(false);
  const [focus, setFocus] = useState('');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [url, setUrl] = useState('');
  const q = useQuery<Monthly>({
    queryKey: ['monthly', months],
    queryFn: ({ signal }) => get(`/v1/reports/monthly?months=${Number(months) + 1}`, signal),
    enabled: open,
  });
  const data = q.data;
  const choices = useMemo(() => (data?.months ?? []).filter((m) => includeCurrent || !m.partial), [data, includeCurrent]);
  // o servidor manda um mês a mais (o corrente); sem o corrente, ficam exatamente N meses fechados
  const view = useMemo<Monthly | null>(() => {
    if (!data) return null;
    return { ...data, months: [...data.months.filter((m) => !m.partial).slice(-Number(months)), ...data.months.filter((m) => m.partial)] };
  }, [data, months]);
  useEffect(() => {
    if (!choices.length) return;
    if (!choices.some((m) => m.month === focus)) setFocus(choices[choices.length - 1]!.month);
  }, [choices, focus]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!open || !view || !focus || !cv) return;
    let cancel = false;
    void (async () => {
      try { await Promise.all([document.fonts.load(`800 100px ${FONT}`), document.fonts.load(`500 40px ${FONT}`)]); } catch { /* usa a fonte do sistema */ }
      if (cancel) return;
      const g = cv.getContext('2d');
      if (!g) return;
      drawStory(g, view, { focus, hideValues, includeCurrent });
      setUrl(cv.toDataURL('image/png'));
    })();
    return () => { cancel = true; };
  }, [open, view, focus, hideValues, includeCurrent]);

  const fileName = `resultado-${focus || 'mes'}.png`;
  const share = async () => {
    const cv = canvasRef.current;
    if (!cv) return;
    const blob = await new Promise<Blob | null>((r) => cv.toBlob(r, 'image/png'));
    if (!blob) return;
    const file = new File([blob], fileName, { type: 'image/png' });
    try {
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: 'Meu resultado do mês' });
      else download();
    } catch (e) { if ((e as Error).name !== 'AbortError') toast.err(e, 'Não deu para compartilhar'); }
  };
  const download = () => {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url; a.download = fileName; a.click();
  };

  return (
    <Modal open={open} onClose={onClose} size="lg" title="Story do mês"
      description="Imagem em formato story (1080×1920) com sua média de lucro mensal, o mês em destaque e o comparativo mês a mês."
      footer={<>
        <Button onClick={onClose}>Fechar</Button>
        <Button icon={<Download className="h-4 w-4" />} onClick={download} disabled={!url}>Baixar PNG</Button>
        <Button variant="primary" icon={<Share2 className="h-4 w-4" />} onClick={() => { void share(); }} disabled={!url}>Compartilhar</Button>
      </>}>
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_260px]">
        <div className="order-2 space-y-4 md:order-1">
          <Segmented label="Meses no gráfico" value={months} onChange={setMonths}
            options={[{ value: '3', label: '3 meses' }, { value: '6', label: '6 meses' }, { value: '12', label: '12 meses' }]} />
          <label className="block space-y-1.5">
            <span className="text-[13px] font-medium">Mês em destaque</span>
            <Select value={focus} onChange={(e) => setFocus(e.target.value)} disabled={!choices.length}>
              {[...choices].reverse().map((m) => (
                <option key={m.month} value={m.month}>{cap(MONTH_LONG[mIdx(m.month)]!)} {m.month.slice(0, 4)}{m.partial ? ' (em andamento)' : ''}</option>
              ))}
            </Select>
          </label>
          <Switch checked={includeCurrent} onChange={setIncludeCurrent} label="Incluir o mês atual (parcial)" />
          <Switch checked={hideValues} onChange={setHideValues} label="Esconder os valores (mostra só % e o gráfico)" />
          {data && !data.metaConnected && (
            <Callout tone="warn" title="Meta não conectada">Sem o gasto com anúncios não dá para calcular o lucro — a imagem mostra o líquido (depois das taxas).</Callout>
          )}
          {data?.metaConnected && (
            <p className="text-xs text-muted">Lucro = líquido (depois das taxas{data.feeEstimatePct ? `, ${String(data.feeEstimatePct).replace('.', ',')}% estimada` : ''}) − gasto da conta de anúncios conectada. Média só com meses fechados.</p>
          )}
          {q.isError && <Callout tone="err" title="Não deu para carregar os meses">Tente de novo em instantes.</Callout>}
        </div>
        <div className="order-1 md:order-2">
          {url ? <img src={url} alt="Prévia do story do mês" className="mx-auto w-full max-w-[260px] rounded-2xl shadow-lg ring-1 ring-border" />
            : <Skeleton className="mx-auto aspect-[9/16] w-full max-w-[260px] rounded-2xl" />}
        </div>
      </div>
      <canvas ref={canvasRef} width={W} height={H} className="hidden" aria-hidden />
    </Modal>
  );
}

