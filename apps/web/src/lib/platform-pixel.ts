import { useEffect } from 'react';
import { get } from './api';

/**
 * Pixel da própria plataforma (marketing do PayTracking) — só nas páginas públicas (página de
 * vendas e cadastro) e só em produção (o servidor decide em /v1/public/tracking).
 * Nunca roda dentro do painel logado: depois de entrar ou criar a conta a página é recarregada,
 * o que descarta o script da Meta (que leria textos e dados do painel).
 */
interface Cfg { key: string; pixelId: string; script: string; endpoint: string; currency: string; country: string; ic?: { click: string; rule: string; value: string } }

let state: 'idle' | 'loading' | 'loaded' | 'off' = 'idle';

export const platformPixelLoaded = () => state === 'loaded';

/**
 * CompleteRegistration no navegador, com o mesmo eventID que o servidor envia pela Conversions API
 * (a Meta deduplica). Espera um instante para o envio sair antes de a página recarregar.
 */
export async function trackPlatformRegistration(eventId: string | undefined) {
  // pelo pixel.js: ele lê e-mail, telefone e nome do formulário e re-inicia o pixel com esses dados
  // (correspondência avançada manual) antes de disparar
  const tracker = (window as unknown as { tracker?: { track: (e: string, p?: object, o?: { eventId?: string }) => unknown } }).tracker;
  if (state !== 'loaded' || !eventId || !tracker) return;
  try { tracker.track('complete_registration', { content_name: 'PayTracking — cadastro (teste grátis)', status: true }, { eventId }); } catch { return; }
  await new Promise((r) => setTimeout(r, 400));
}

function inject(c: Cfg) {
  const origin = new URL(c.script).origin;
  for (const href of [origin, 'https://connect.facebook.net']) {
    const l = document.createElement('link');
    l.rel = 'preconnect';
    l.href = href;
    if (href === origin) l.crossOrigin = 'anonymous';
    document.head.appendChild(l);
  }
  // mesmo snippet do painel de Pixels (com InitiateCheckout no clique), eventos automáticos da Meta desligados
  const s = document.createElement('script');
  s.async = true;
  s.crossOrigin = 'anonymous';
  s.src = c.script;
  s.setAttribute('data-key', c.key);
  s.setAttribute('data-pixel-id', c.pixelId);
  s.setAttribute('data-endpoint', c.endpoint);
  s.setAttribute('data-currency', c.currency);
  s.setAttribute('data-country', c.country);
  if (c.ic) {
    s.setAttribute('data-ic-click', c.ic.click);
    s.setAttribute('data-ic-rule', c.ic.rule);
    s.setAttribute('data-ic-value', c.ic.value);
  }
  s.setAttribute('data-auto-config', '0');
  document.head.appendChild(s);
}

/** Use nas páginas públicas. O servidor só devolve o pixel para visitantes sem sessão. */
export function usePlatformPixel() {
  useEffect(() => {
    if (state === 'loaded') {
      // navegação dentro do app (ex.: página de vendas → cadastro): novo PageView
      (window as unknown as { tracker?: { track: (e: string) => void } }).tracker?.track('page_view');
      return;
    }
    if (state !== 'idle') return;
    state = 'loading';
    get<{ pixel: Cfg | null; signedIn: boolean }>('/v1/public/tracking')
      .then((r) => {
        if (!r?.pixel) { state = r?.signedIn ? 'idle' : 'off'; return; }
        inject(r.pixel);
        state = 'loaded';
      })
      .catch(() => { state = 'idle'; });
  }, []);
}

/** UTMs guardadas pelo pixel (para registrar a origem do cadastro). */
export function storedUtms(): Record<string, string> | undefined {
  try {
    const v = JSON.parse(localStorage.getItem('pt_utms') ?? 'null');
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
}
