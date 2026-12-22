/**
 * De onde veio um cadastro: rótulo curto ("YouTube", "Instagram", "Meta Ads", "Google", "Direto"...)
 * a partir das UTMs, dos parâmetros de clique (fbclid/gclid...) e do domínio que mandou a visita.
 * As UTMs mandam (são o que você colocou no link); sem elas, vale o clique pago e depois o referrer.
 */

const UTM_SOURCES: Array<[RegExp, string]> = [
  [/^(yt|youtube|youtu)/, 'YouTube'],
  [/^(ig|insta)/, 'Instagram'],
  [/^(fb|facebook|meta)/, 'Meta Ads'],
  [/^tiktok|^tt$/, 'TikTok'],
  [/^(google|gads|adwords)/, 'Google'],
  [/^(whats|wa$|zap)/, 'WhatsApp'],
  [/^(e-?mail|newsletter)/, 'E-mail'],
  [/^(chatgpt|openai)/, 'ChatGPT'],
  [/^(x|twitter)$/, 'X (Twitter)'],
  [/^linkedin/, 'LinkedIn'],
  [/^telegram/, 'Telegram'],
  [/^kwai/, 'Kwai'],
  [/^app-android/, 'App Android'],
];

const HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/, 'YouTube'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/, 'Facebook'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)google\.[a-z.]+$|^(www\.)?google$/, 'Google'],
  [/(^|\.)(bing\.com|duckduckgo\.com|yahoo\.com|search\.brave\.com)$/, 'Busca (outros)'],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, 'WhatsApp'],
  [/(^|\.)(chatgpt\.com|openai\.com)$/, 'ChatGPT'],
  [/(^|\.)(perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com)$/, 'Assistentes de IA'],
  [/(^|\.)(t\.co|x\.com|twitter\.com)$/, 'X (Twitter)'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'LinkedIn'],
  [/(^|\.)(t\.me|telegram\.org)$/, 'Telegram'],
  [/(^|\.)kwai\.com$/, 'Kwai'],
];

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function classifySource(i: { utmSource?: string | null; utmMedium?: string | null; referrer?: string | null; clickIds?: string[] | null }): string {
  const src = (i.utmSource ?? '').trim().toLowerCase();
  const medium = (i.utmMedium ?? '').trim().toLowerCase();
  if (src) {
    for (const [re, label] of UTM_SOURCES) {
      if (re.test(src)) {
        // Instagram com mídia paga (cpc/paid/ads) é anúncio da Meta
        if (label === 'Instagram' && /cpc|paid|ads?$|pago/.test(medium)) return 'Meta Ads';
        return label;
      }
    }
    return title(src.slice(0, 40));
  }
  const ids = i.clickIds ?? [];
  if (ids.includes('fbclid')) return 'Meta Ads';
  if (ids.some((k) => k === 'gclid' || k === 'gbraid' || k === 'wbraid')) return 'Google Ads';
  if (ids.includes('ttclid')) return 'TikTok Ads';
  const host = (i.referrer ?? '').trim().toLowerCase().replace(/^www\./, '');
  if (!host) return 'Direto';
  for (const [re, label] of HOSTS) if (re.test(host)) return label;
  return host.slice(0, 60);
}

/** Cookie pt_src gravado pelo site no primeiro acesso: { r: domínio de origem, l: página de entrada, k: parâmetros de clique, u/m/c: UTMs }. */
export function parseSourceCookie(raw: string | undefined | null): { referrer: string | null; landing: string | null; clickIds: string[]; utmSource: string | null; utmMedium: string | null; utmCampaign: string | null } | null {
  if (!raw || raw.length > 1200) return null;
  try {
    const v = JSON.parse(decodeURIComponent(raw)) as { r?: unknown; l?: unknown; k?: unknown; u?: unknown; m?: unknown; c?: unknown };
    const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 120) : null);
    const referrer = typeof v.r === 'string' && /^[a-z0-9.-]{1,120}$/i.test(v.r) ? v.r.toLowerCase() : null;
    const landing = typeof v.l === 'string' && v.l.startsWith('/') ? v.l.slice(0, 300) : null;
    const clickIds = Array.isArray(v.k) ? v.k.filter((x): x is string => typeof x === 'string' && /^[a-z]{4,8}$/.test(x)).slice(0, 5) : [];
    return { referrer, landing, clickIds, utmSource: str(v.u), utmMedium: str(v.m), utmCampaign: str(v.c) };
  } catch {
    return null;
  }
}
