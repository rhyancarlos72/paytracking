/**
 * Origem do primeiro acesso ao site (YouTube, Instagram, Google, anúncio, direto...), num cookie do
 * próprio domínio para o servidor ler no cadastro — inclusive no cadastro com Google.
 * Guarda só o domínio de quem mandou, a página de entrada (sem parâmetros), os nomes dos parâmetros de
 * clique (fbclid/gclid/ttclid, sem o valor) e as UTMs. Não sobrescreve: vale o primeiro contato.
 */
const CLICK_IDS = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid'];

export function recordFirstVisit() {
  try {
    if (/(?:^|;\s*)pt_src=/.test(document.cookie)) return;
    const own = location.hostname.replace(/^www\./, '');
    let r = '';
    try {
      const h = document.referrer ? new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, '') : '';
      // o próprio site, o checkout e a volta do login com Google não são origem
      if (h && h !== own && !h.endsWith(`.${own}`) && h !== 'accounts.google.com') r = h;
    } catch { /* referrer inválido */ }
    const q = new URLSearchParams(location.search);
    const v: Record<string, unknown> = { r, l: location.pathname.slice(0, 200) };
    const k = CLICK_IDS.filter((x) => q.has(x));
    if (k.length) v.k = k;
    const u = q.get('utm_source') ?? q.get('ref') ?? q.get('origem');
    if (u) v.u = u.slice(0, 80);
    if (q.get('utm_medium')) v.m = q.get('utm_medium')!.slice(0, 80);
    if (q.get('utm_campaign')) v.c = q.get('utm_campaign')!.slice(0, 80);
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `pt_src=${encodeURIComponent(JSON.stringify(v))}; Path=/; Max-Age=${90 * 86400}; SameSite=Lax${secure}`;
  } catch { /* cookies bloqueados */ }
}
