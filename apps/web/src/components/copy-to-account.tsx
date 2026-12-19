import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { get, post } from '../lib/api';
import { useToast } from './toast';
import { Button, Callout, Modal, Segmented, Skeleton } from './ui';

type Level = 'campaign' | 'adset' | 'ad';
type Account = { id: string; name: string; currency: string; status: number; timezone?: string };

const LABEL: Record<Level, [string, string]> = { campaign: ['campanha', 'campanhas'], adset: ['conjunto', 'conjuntos'], ad: ['anúncio', 'anúncios'] };

/**
 * Copia campanhas/conjuntos/anúncios para outra conta de anúncio (inclusive de outra BM),
 * desde que o usuário conectado tenha acesso às duas. A Meta não copia entre contas,
 * então o servidor recria tudo na conta de destino.
 */
export function CopyToAccountModal({ open, onClose, ids, level, names, onDone }: {
  open: boolean; onClose: () => void; ids: string[]; level: Level; names?: Record<string, string>; onDone?: () => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const accounts = useQuery<{ selected: string | null; accounts: Account[] }>({ queryKey: ['meta-ad-accounts'], queryFn: () => get('/v1/meta/ad-accounts'), enabled: open, staleTime: 60_000 });
  const [target, setTarget] = useState('');
  const [status, setStatus] = useState<'PAUSED' | 'ACTIVE'>('PAUSED');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [pixelId, setPixelId] = useState('');
  useEffect(() => { if (open) setProgress(null); }, [open]);
  useEffect(() => { setPixelId(''); }, [target]);

  const source = accounts.data?.selected ?? null;
  const sourceAcc = accounts.data?.accounts.find((a) => a.id === source);
  const options = (accounts.data?.accounts ?? []).filter((a) => a.id !== source);
  const chosen = options.find((a) => a.id === target);
  const currencyMismatch = !!(chosen && sourceAcc && chosen.currency !== sourceAcc.currency);
  // pixels do item na conta de destino: permite trocar (ex.: pixel sem API de Conversões ou não compartilhado)
  const px = useQuery<EntityPixels>({
    queryKey: ['entity-pixels', ids[0], level, target], enabled: open && !!target && ids.length > 0, staleTime: 60_000,
    queryFn: () => get(`/v1/meta/entities/${ids[0]}/pixels?type=${level}&accountId=${target}`),
  });
  const pxCurrent = px.data?.current ?? [];
  const pxMissing = pxCurrent.filter((c) => !c.inAccount);
  const pxNoCapi = pxCurrent.filter((c) => !c.capi);
  const fxRate = useQuery<{ rate: string; date: string } | null>({
    queryKey: ['fx-quote', sourceAcc?.currency, chosen?.currency], enabled: open && currencyMismatch,
    queryFn: () => get(`/v1/fx/quote?from=${sourceAcc!.currency}&to=${chosen!.currency}`), staleTime: 10 * 60_000,
  });
  const inactive = !!(chosen && chosen.status !== 1);
  const [one, many] = LABEL[level];
  const noun = ids.length === 1 ? one : many;

  const run = async () => {
    if (!chosen || progress) return;
    setProgress({ done: 0, total: ids.length });
    let ok = 0, adsets = 0, ads = 0, failed = 0;
    const errors: string[] = [];
    const warnings = new Set<string>();
    let fx: { from: string; to: string; rate: string; examples: Array<{ from: string; to: string }> } | null = null;
    for (const id of ids) {
      try {
        const d: any = await post(`/v1/meta/entities/${id}/copy-to-account`, { type: level, accountId: chosen.id, status, ...(pixelId ? { pixelId } : {}) });
        ok++; adsets += d?.adsets ?? 0; ads += d?.ads ?? 0; failed += d?.failed ?? 0;
        if (d?.failed && d?.firstError) errors.push(d.firstError);
        for (const w of d?.warnings ?? []) warnings.add(w);
        if (d?.fx && !fx?.examples.length) fx = d.fx;
      } catch (e) {
        errors.push(`${names?.[id] ?? id}: ${e instanceof Error ? e.message : 'erro'}`);
      }
      setProgress((p) => p && { ...p, done: p.done + 1 });
    }
    setProgress(null);
    void qc.invalidateQueries({ queryKey: ['campaigns'] });
    if (ok) {
      const parts = [level !== 'ad' && adsets ? `${adsets} conjunto(s)` : '', level !== 'ad' && ads ? `${ads} anúncio(s)` : ''].filter(Boolean).join(' e ');
      toast.ok(`${ok} ${ok === 1 ? one : many} copiad${level === 'campaign' ? 'a' : 'o'}${ok === 1 ? '' : 's'} para ${chosen.name}`,
        `${parts ? `Com ${parts}. ` : ''}${status === 'PAUSED' ? 'Criad' + (level === 'campaign' ? 'a' : 'o') + (ok === 1 ? '' : 's') + ' pausad' + (level === 'campaign' ? 'a' : 'o') + (ok === 1 ? '' : 's') + ': revise e ative no Gerenciador da outra conta.' : 'Já ativ' + (level === 'campaign' ? 'a' : 'o') + (ok === 1 ? '' : 's') + ' na outra conta.'}${fx ? ` ${fxLine(fx)}` : ''}`);
    }
    if (warnings.size) toast.err(new Error([...warnings].slice(0, 2).join(' · ')), 'Atenção');
    if (failed) toast.err(new Error(errors[0] ?? 'A Meta recusou parte dos itens.'), `${failed} item(ns) não foram copiados`);
    else if (errors.length) toast.err(new Error(errors.slice(0, 3).join(' · ')), `${errors.length} não ${errors.length === 1 ? 'foi copiado' : 'foram copiados'}`);
    if (ok) { onDone?.(); onClose(); }
  };

  const busy = !!progress;
  return (
    <Modal open={open} onClose={() => { if (!busy) onClose(); }} title="Copiar para outra conta de anúncio"
      description={`${ids.length} ${noun} ${ids.length === 1 ? 'será recriad' + (level === 'campaign' ? 'a' : 'o') : 'serão recriad' + (level === 'campaign' ? 'as' : 'os')} na conta escolhida, com ${level === 'campaign' ? 'os mesmos conjuntos e anúncios' : level === 'adset' ? 'os mesmos anúncios' : 'o mesmo criativo'}. A original continua como está.`}
      footer={<>
        <Button onClick={onClose} disabled={busy}>Cancelar</Button>
        <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={busy} disabled={!chosen || inactive || busy} onClick={() => { void run(); }}>
          {progress ? `Copiando ${Math.min(progress.done + 1, progress.total)} de ${progress.total}…` : `Copiar ${ids.length > 1 ? `as ${ids.length}` : ''}`.trim()}
        </Button>
      </>}>
      <div className="space-y-4">
        {accounts.isLoading ? <Skeleton className="h-10 w-full" /> : accounts.isError ? (
          <Callout tone="err" title="Não deu para carregar suas contas">{accounts.error instanceof Error ? accounts.error.message : 'Tente de novo.'}</Callout>
        ) : options.length === 0 ? (
          <Callout tone="warn" title="Nenhuma outra conta disponível">
            Seu perfil do Facebook conectado só tem acesso a esta conta. Para copiar para outra conta (ou outra BM), peça acesso de anunciante nela para o mesmo perfil e reconecte em Integrações.
          </Callout>
        ) : (
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-semibold">Conta de destino</span>
            <select className="input h-11 w-full cursor-pointer" value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy}>
              <option value="">Escolha a conta…</option>
              {options.map((a) => (
                <option key={a.id} value={a.id}>{a.name} · {a.id.replace('act_', '')} · {a.currency}{a.status !== 1 ? ' (inativa)' : ''}</option>
              ))}
            </select>
          </label>
        )}

        {currencyMismatch && sourceAcc && chosen && (
          <Callout tone="info" title={`Orçamentos convertidos de ${sourceAcc.currency} para ${chosen.currency}`}>
            Orçamentos, limite de gasto e lances vão pela cotação do dia.
            {fxRate.data?.rate ? <> Exemplo: {fmt(10, sourceAcc.currency)} → <b>{fmt(10 * Number(fxRate.data.rate), chosen.currency)}</b> (1 {sourceAcc.currency} = {Number(fxRate.data.rate).toLocaleString('pt-BR', { maximumFractionDigits: 4 })} {chosen.currency}).</> : null}
            {' '}Se o valor convertido ficar abaixo do mínimo da Meta na moeda de destino, a Meta recusa e avisamos.
          </Callout>
        )}
        {inactive && <Callout tone="err" title="Conta de destino não está ativa">Ela está desativada ou com pagamento pendente na Meta. Resolva no Gerenciador antes de copiar.</Callout>}

        {chosen && (px.data?.options.length ?? 0) > 0 && (
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-semibold">Pixel na conta de destino</span>
            <select className="input h-11 w-full cursor-pointer" value={pixelId} onChange={(e) => setPixelId(e.target.value)} disabled={busy}>
              <option value="">Manter o pixel atual{pxCurrent.length ? ` (${pxCurrent.map((c) => c.name).join(', ')})` : ''}</option>
              {px.data!.options.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.id}{o.capi ? ' · com API de Conversões' : ''}</option>)}
            </select>
            {!pixelId && pxMissing.length > 0 && <span className="mt-1.5 block text-xs text-warn">O pixel atual não está liberado para esta conta: escolha um pixel dela ou compartilhe o atual antes de copiar.</span>}
            {!pixelId && !pxMissing.length && pxNoCapi.length > 0 && <span className="mt-1.5 block text-xs text-muted">O pixel atual não tem API de Conversões na PayTracking. Se puder, escolha um que tenha.</span>}
          </label>
        )}

        <div>
          <span className="mb-1.5 block text-[13px] font-semibold">Como criar na outra conta</span>
          <Segmented label="Status da cópia" value={status} onChange={setStatus}
            options={[{ value: 'PAUSED', label: 'Pausada (recomendado)' }, { value: 'ACTIVE', label: 'Já ativa' }]} />
        </div>

        <Callout tone="info" title="Antes de copiar, confira">
          <ul className="mt-1 list-disc space-y-1 pl-4">
            <li>O <b>pixel</b> precisa estar compartilhado com a conta de destino (Gerenciador de Negócios → Fontes de dados → Pixels → Atribuir ativos).</li>
            <li>A <b>página</b> e o <b>Instagram</b> do anúncio precisam estar liberados para a conta de destino. Com isso o anúncio usa o mesmo post, com curtidas e comentários.</li>
            <li><b>Públicos personalizados</b> são de cada conta. Se a outra conta não tiver acesso, a cópia sai sem eles e avisamos.</li>
          </ul>
        </Callout>
      </div>
    </Modal>
  );
}

const fmt = (v: number, cur: string) => {
  try { return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: cur }).format(v); } catch { return `${v.toFixed(2)} ${cur}`; }
};
const fxLine = (fx: { from: string; to: string; rate: string; examples: Array<{ from: string; to: string }> }) => {
  const ex = fx.examples[0];
  return `Orçamentos convertidos de ${fx.from} para ${fx.to}${ex ? ` (ex.: ${fmt(Number(ex.from), fx.from)} → ${fmt(Number(ex.to), fx.to)})` : ''}.`;
};

export type PixelInfo = { id: string; name: string; capi: boolean; inAccount: boolean };
export type EntityPixels = { accountId: string; current: PixelInfo[]; options: PixelInfo[] };

/** Pixels de cada item (para decidir se oferece a troca ao duplicar). Falhas viram null. */
export async function loadEntityPixels(ids: string[], level: Level, accountId?: string): Promise<Record<string, EntityPixels | null>> {
  const out: Record<string, EntityPixels | null> = {};
  await Promise.all(ids.slice(0, 30).map(async (id) => {
    try { out[id] = await get(`/v1/meta/entities/${id}/pixels?type=${level}${accountId ? `&accountId=${accountId}` : ''}`); } catch { out[id] = null; }
  }));
  return out;
}
/** Itens cujo pixel atual não tem API de Conversões e há outro pixel com API na conta. */
export const needsPixelSwap = (p: EntityPixels | null | undefined) => !!p && p.current.some((c) => !c.capi) && p.options.some((o) => o.capi);

/**
 * Ao duplicar: o pixel do item não tem API de Conversões na PayTracking (ex.: pixel sem token).
 * Pergunta se quer trocar. Trocando, a cópia é recriada na mesma conta com o pixel novo e o MESMO
 * criativo (mesmo post: curtidas e comentários continuam).
 */
export function PixelSwapModal({ open, onClose, ids, level, pixels, names, onKeep, onDone, manual = false }: {
  open: boolean; onClose: () => void; ids: string[]; level: Level; pixels: Record<string, EntityPixels | null>;
  names?: Record<string, string>; onKeep: () => void; onDone?: () => void;
  /** aberto pelo botão "Duplicar com outro pixel": troca em todos, para qualquer pixel da conta */
  manual?: boolean;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const swap = ids.filter((id) => (manual ? !!pixels[id]?.current.length : needsPixelSwap(pixels[id])));
  const keep = ids.filter((id) => !swap.includes(id));
  const currents = [...new Map(swap.flatMap((id) => pixels[id]!.current.filter((c) => manual || !c.capi)).map((c) => [c.id, c])).values()];
  const options = [...new Map(swap.flatMap((id) => pixels[id]!.options).map((o) => [o.id, o])).values()]
    .filter((o) => (manual ? !currents.some((c) => c.id === o.id) : o.capi));
  const [pixelId, setPixelId] = useState('');
  const [status, setStatus] = useState<'ACTIVE' | 'PAUSED'>('ACTIVE');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => { if (open) { setProgress(null); setPixelId(options[0]?.id ?? ''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [one, many] = LABEL[level];
  const fem = level === 'campaign';

  const run = async () => {
    if (!pixelId || progress) return;
    setProgress({ done: 0, total: ids.length });
    let ok = 0, failed = 0;
    const errors: string[] = []; const warnings = new Set<string>();
    for (const id of ids) {
      try {
        const d: any = swap.includes(id)
          ? await post(`/v1/meta/entities/${id}/copy-to-account`, { type: level, accountId: pixels[id]!.accountId, pixelId, status })
          : await post(`/v1/meta/entities/${id}/duplicate`, { type: level });
        ok++; failed += d?.failed ?? 0;
        if (d?.failed && d?.firstError) errors.push(d.firstError);
        for (const w of d?.warnings ?? []) warnings.add(w);
      } catch (e) {
        errors.push(`${names?.[id] ?? id}: ${e instanceof Error ? e.message : 'erro'}`);
      }
      setProgress((p) => p && { ...p, done: p.done + 1 });
    }
    setProgress(null);
    void qc.invalidateQueries({ queryKey: ['campaigns'] });
    const px = options.find((o) => o.id === pixelId)?.name ?? pixelId;
    if (ok) toast.ok(`${ok} ${ok === 1 ? one : many} duplicad${fem ? 'a' : 'o'}${ok === 1 ? '' : 's'}`, `${swap.length ? `Com o pixel "${px}" e o mesmo post (curtidas e comentários juntos). ` : ''}As cópias aparecem aqui em instantes.`);
    if (warnings.size) toast.err(new Error([...warnings].slice(0, 2).join(' · ')), 'Atenção');
    if (errors.length) toast.err(new Error(errors.slice(0, 3).join(' · ')), failed ? `${failed} item(ns) não foram copiados` : `${errors.length} não ${errors.length === 1 ? 'foi duplicado' : 'foram duplicados'}`);
    if (ok) { onDone?.(); onClose(); }
  };

  const busy = !!progress;
  return (
    <Modal open={open} onClose={() => { if (!busy) onClose(); }} title={manual ? 'Duplicar com outro pixel' : 'Trocar o pixel na cópia?'}
      description={manual ? <>Pixel atual: <b>{currents.map((c) => c.name).join(', ') || '—'}</b>. Escolha o pixel que a cópia vai usar.</> : <>{swap.length === 1 && ids.length === 1 ? `Est${fem ? 'a' : 'e'} ${one}` : `${swap.length} de ${ids.length} ${many}`} usa{swap.length === 1 ? '' : 'm'} o pixel <b>{currents.map((c) => c.name).join(', ')}</b>, que não tem API de Conversões na PayTracking. Sem ela, a Meta recebe menos compras e otimiza pior.</>}
      footer={<>
        {manual ? <Button onClick={onClose} disabled={busy}>Cancelar</Button> : <Button onClick={() => { onClose(); onKeep(); }} disabled={busy}>Manter o pixel e duplicar</Button>}
        <Button variant="primary" loading={busy} disabled={!pixelId || busy} onClick={() => { void run(); }}>
          {progress ? `Duplicando ${Math.min(progress.done + 1, progress.total)} de ${progress.total}…` : 'Trocar pixel e duplicar'}
        </Button>
      </>}>
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-[13px] font-semibold">Pixel da cópia</span>
          <select className="input h-11 w-full cursor-pointer" value={pixelId} onChange={(e) => setPixelId(e.target.value)} disabled={busy}>
            {options.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.id}{o.capi ? ' · com API de Conversões' : ' · sem API de Conversões'}</option>)}
          </select>
        </label>
        <div>
          <span className="mb-1.5 block text-[13px] font-semibold">A cópia nasce</span>
          <Segmented label="Status da cópia" value={status} onChange={setStatus}
            options={[{ value: 'ACTIVE', label: 'Já ativa' }, { value: 'PAUSED', label: 'Pausada' }]} />
        </div>
        <Callout tone="info" title="O que muda">
          <ul className="mt-1 list-disc space-y-1 pl-4">
            <li>Os conjuntos copiados passam a otimizar pelo pixel escolhido.</li>
            <li>Os anúncios usam <b>o mesmo post</b>: curtidas, comentários e compartilhamentos continuam.</li>
            <li>A original não muda. {keep.length ? `${keep.length} item(ns) já usa(m) pixel com API e serão duplicados normalmente.` : ''}</li>
          </ul>
        </Callout>
      </div>
    </Modal>
  );
}
