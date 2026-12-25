import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { get, qs } from '../lib/api';
import { money, PROVIDER_LABEL } from '../lib/format';
import { armAutoUnlock, audioUnlocked, loadSettings, onSoundChange, playSaleSound, syncAccountSound, tabWasDiscarded, unlockAudio } from '../lib/sale-sound';
import { useSession } from '../lib/session';
import { useToast } from './toast';
import { mask } from '../lib/privacy';

interface FeedSale { id: string; provider: string; transaction_id: string; amount_minor: string | null; currency: string | null; utm_campaign: string | null; pixel_name: string | null }

const PLAYED_KEY = 'pt_sale_played';
/** O som é marcado à parte: uma aba sem permissão de som mostra o aviso, mas deixa outra aba tocar. */
const SOUNDED_KEY = 'pt_sale_sounded';

/**
 * Celular/tablet: com o app em segundo plano o JS fica congelado e quem avisa é a notificação do sistema.
 * Computador: a aba em segundo plano CONTINUA tocando (o navegador permite depois do primeiro clique),
 * porque a notificação do Windows/Mac costuma chegar sem som — era o "sem som no desktop".
 */
export function isMobileDevice(): boolean {
  const n = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  if (typeof n.userAgentData?.mobile === 'boolean') return n.userAgentData.mobile;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(n.userAgent) || (/Macintosh/.test(n.userAgent) && n.maxTouchPoints > 1);
}
/** Marca a venda como avisada; false se outra aba já avisou (evita som repetido com várias abas abertas). */
function claim(id: string, key = PLAYED_KEY): boolean {
  try {
    const now = Date.now();
    const played = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, number>;
    if (played[id]) return false;
    played[id] = now;
    for (const [k, v] of Object.entries(played)) if (now - v > 6 * 3600_000) delete played[k];
    localStorage.setItem(key, JSON.stringify(played));
    return true;
  } catch {
    return true;
  }
}

function release(ids: string[], key: string) {
  try {
    const played = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, number>;
    for (const id of ids) delete played[id];
    localStorage.setItem(key, JSON.stringify(played));
  } catch { /* sem storage */ }
}
/** Toca uma vez por venda entre todas as abas; só marca como tocada a aba que consegue tocar. */
async function soundOnce(ids: string[]): Promise<boolean> {
  if (!loadSettings().enabled) return false;
  if (!audioUnlocked()) await unlockAudio();
  if (!audioUnlocked()) return false;
  const mine = ids.filter((id) => claim(id, SOUNDED_KEY));
  if (!mine.length) return false;
  const ok = await playSaleSound().catch(() => false);
  if (!ok) release(mine, SOUNDED_KEY);
  return ok;
}

/**
 * Aviso de venda aprovada em qualquer página do painel: toca o som escolhido, mostra o valor e
 * atualiza os números. Consulta a cada 15 s (30 s com a aba em segundo plano) e na hora em que
 * chega um push do service worker.
 */
export function useSaleNotifier(enabled = true) {
  const s = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  // título/assinatura personalizados (Configurações → Notificações)
  const style = useQuery<{ title: string | null; label: string | null }>({ queryKey: ['notify-style'], queryFn: () => get('/v1/push/style'), enabled, staleTime: 60_000 });
  const styleRef = useRef(style.data);
  styleRef.current = style.data;

  useEffect(() => {
    if (!enabled) return; // painel bloqueado (assinatura vencida): não consulta o feed de vendas
    armAutoUnlock();
    // aba recarregada pelo Chrome (Economia de memória): é isso que "desliga" o som sozinho
    setTimeout(() => {
      if (!tabWasDiscarded() || !loadSettings().enabled || audioUnlocked()) return;
      try { if (sessionStorage.getItem('pt_discard_tip')) return; sessionStorage.setItem('pt_discard_tip', '1'); } catch { /* sem storage */ }
      toastRef.current.info('O Chrome desligou esta aba para economizar memória',
        'Por isso o som de vendas desligou. Para não acontecer mais: Configurações do Chrome → Desempenho → "Sempre manter estes sites ativos" → Adicionar → paytracking.com.br. Clique em qualquer lugar para religar o som agora.');
    }, 1500);
    void syncAccountSound(); // som salvo na conta vira o principal neste aparelho
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let floor: string | null = null;
    let cursor: string | null = null;
    const seen = new Set<string>();
    const originalTitle = { value: '' };

    /** Devolve true se ESTE painel tocou o som (o service worker então deixa a notificação muda). */
    const announce = async (sales: FeedSale[]): Promise<boolean> => {
      const mine = sales.filter((x) => claim(x.id));
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['recent-sales'] });
      void qc.invalidateQueries({ queryKey: ['payments'] });
      // celular com o app em segundo plano: quem avisa é a notificação do sistema (som/vibração)
      // o som corre junto com os avisos (nunca trava a checagem de vendas) e tem prazo para responder
      const sound = document.visibilityState === 'visible' || !isMobileDevice()
        ? Promise.race([soundOnce(sales.map((x) => x.id)).catch(() => false), new Promise<boolean>((r) => setTimeout(() => r(false), 3500))])
        : Promise.resolve(false);
      if (!mine.length) return sound; // outra aba já mostrou o aviso, mas pode não ter conseguido tocar
      for (const x of mine.slice(0, 3)) {
        const value = x.amount_minor && x.currency ? money(x.amount_minor, x.currency) : 'valor não informado';
        const st = styleRef.current;
        toastRef.current.ok(`${st?.title ?? 'Venda aprovada!'} ${value}`, [mask('campanha', x.utm_campaign), PROVIDER_LABEL[x.provider] ?? x.provider, st?.label ?? mask('pixel', x.pixel_name)].filter(Boolean).join(' · '));
      }
      if (mine.length > 3) toastRef.current.ok(`+${mine.length - 3} venda(s) aprovada(s)`);
      // título da aba pisca a venda por alguns segundos
      if (!originalTitle.value) originalTitle.value = document.title;
      document.title = `💰 ${mine.length > 1 ? `${mine.length} vendas!` : 'Venda aprovada!'} · PayTracking`;
      setTimeout(() => { document.title = originalTitle.value; originalTitle.value = ''; }, 8000);
      return sound;
    };

    let running: Promise<boolean> | null = null;
    const tick = (): Promise<boolean> => (running ??= poll().finally(() => { running = null; }));
    const poll = async (): Promise<boolean> => {
      let played = false;
      try {
        const r = await get<{ cursor: string; sales: FeedSale[] }>(`/v1/sales/feed${cursor ? qs({ after: cursor, floor: floor ?? undefined }) : ''}`);
        floor ??= r.cursor;
        cursor = r.cursor;
        const fresh = r.sales.filter((x) => !seen.has(x.id));
        fresh.forEach((x) => seen.add(x.id));
        if (fresh.length) played = await announce(fresh);
      } catch { /* sem rede: tenta no próximo ciclo */ }
      clearTimeout(timer); // uma checagem só por vez (antes, cada push criava mais um ciclo em paralelo)
      if (!stopped) timer = setTimeout(() => void tick(), document.hidden ? 30_000 : 15_000);
      return played;
    };
    void tick();

    // push do service worker (venda aprovada): consulta na hora e responde se tocou o som
    const onMessage = async (e: MessageEvent) => {
      const msg = e.data as { type?: string; payload?: { title?: string; body?: string } } | null;
      const reply = (played: boolean) => e.ports?.[0]?.postMessage({ played });
      if (msg?.type === 'sale') {
        if (!cursor) return reply(false);
        clearTimeout(timer);
        reply(await tick());
      }
      // push de teste com o painel aberto: toca o som escolhido para confirmar que está tudo certo
      if (msg?.type === 'sale-test') {
        const canPlay = document.visibilityState === 'visible' || !isMobileDevice();
        reply(canPlay ? await Promise.race([playSaleSound().catch(() => false), new Promise<boolean>((r) => setTimeout(() => r(false), 3000))]) : false);
        toastRef.current.ok(msg.payload?.title ?? 'Notificação de teste', msg.payload?.body);
      }
    };
    const onSwMessage = (e: MessageEvent) => void onMessage(e);
    navigator.serviceWorker?.addEventListener('message', onSwMessage);
    return () => {
      stopped = true;
      clearTimeout(timer);
      navigator.serviceWorker?.removeEventListener('message', onSwMessage);
    };
  }, [s.org.id, qc, enabled]);
}

/** Botão discreto na barra superior enquanto o navegador não liberou o som (política de autoplay). */
export function SoundUnlockButton() {
  const [, force] = useState(0);
  useEffect(() => onSoundChange(() => force((n) => n + 1)), []);
  const settings = loadSettings();
  if (!settings.enabled || audioUnlocked()) return null;
  return (
    <button onClick={async () => { await unlockAudio(); void playSaleSound({ volume: settings.volume * 0.6 }); }}
      aria-label="Ativar som de vendas"
      className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2 text-xs font-semibold text-primary transition hover:bg-primary/15 min-[430px]:px-2.5 sm:px-3"
      title="O navegador só toca sons depois de um clique na página">
      {/* celular estreito: só o ícone (o texto empurrava a barra do topo para fora da tela) */}
      <Volume2 className="h-4 w-4 animate-pulse min-[430px]:h-3.5 min-[430px]:w-3.5 min-[430px]:animate-none" aria-hidden />
      <span className="hidden min-[430px]:inline sm:hidden" aria-hidden>Ativar som</span><span className="hidden sm:inline" aria-hidden>Ativar som de vendas</span>
    </button>
  );
}
