import { MetaApiError, type MetaClient } from './client.js';

/**
 * Copiar campanha / conjunto / anúncio para OUTRA conta de anúncios (inclusive de outra BM, desde que quem
 * conectou o Facebook tenha acesso a ela). A Meta só duplica dentro da mesma conta (/copies), então aqui a
 * estrutura é recriada na conta de destino com as mesmas configurações:
 *  - campanha → campanha + conjuntos + anúncios;
 *  - conjunto → a campanha "mãe" (mesmas configurações) + este conjunto + anúncios;
 *  - anúncio → campanha e conjunto "mãe" + este anúncio.
 * O anúncio reaproveita o MESMO post (curtidas e comentários juntos) quando a página está liberada para a
 * conta de destino; sem post, o criativo é recriado copiando imagens/vídeos para a conta de destino.
 * Itens excluídos/arquivados não são copiados. A campanha nasce com o status escolhido (padrão: pausada);
 * conjuntos e anúncios mantêm o status de origem.
 */

export type CopyType = 'campaign' | 'adset' | 'ad';
export interface CopyResult {
  newId: string; campaignId: string; adsets: number; ads: number; failed: number;
  firstError: string | null; warnings: string[]; targetAccountId: string;
  /** Preenchido quando as contas têm moedas diferentes e os valores foram convertidos. */
  fx?: { from: string; to: string; rate: string; rateDate: string; examples: Array<{ from: string; to: string }> };
}

/**
 * Moedas em que a Meta guarda orçamentos SEM centavos (offset 1); as demais usam centavos (offset 100).
 * https://developers.facebook.com/docs/marketing-api/currencies
 */
const META_NO_CENTS = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
export const metaOffset = (cur: string) => (META_NO_CENTS.has(cur.toUpperCase()) ? 1 : 100);

/**
 * Converte um valor da Meta (orçamento, limite, lance) da moeda de origem para a de destino.
 * rate = quanto 1 unidade de `from` vale em `to`. Arredonda para o centavo (ou unidade) mais próximo,
 * nunca abaixo de 1.
 */
export function convertMetaMoney(units: string | number, from: string, to: string, rate: string): string {
  const major = Number(units) / metaOffset(from);
  const out = Math.round(major * Number(rate) * metaOffset(to));
  return String(Math.max(1, out));
}

export interface MoneyConverter { from: string; to: string; rate: string; rateDate: string }

const CAMPAIGN_FIELDS = 'name,objective,buying_type,special_ad_categories,special_ad_category_country,bid_strategy,daily_budget,lifetime_budget,spend_cap,status,account_id';
const ADSET_FIELDS = 'name,campaign_id,optimization_goal,billing_event,bid_strategy,bid_amount,bid_constraints,daily_budget,lifetime_budget,targeting,promoted_object,attribution_spec,destination_type,end_time,pacing_type,is_dynamic_creative,dsa_beneficiary,dsa_payor,status,effective_status';
const AD_FIELDS = 'name,adset_id,status,effective_status,account_id,creative{id,name,object_story_id,effective_object_story_id,object_story_spec,asset_feed_spec,url_tags,degrees_of_freedom_spec}';

const live = (rows: any[]) => rows.filter((x) => !['DELETED', 'ARCHIVED'].includes(String(x?.effective_status ?? x?.status ?? '').toUpperCase()));
const json = (v: unknown) => JSON.stringify(v);
const statusOf = (s: unknown) => (String(s ?? '').toUpperCase() === 'ACTIVE' ? 'ACTIVE' : 'PAUSED');

/** Dica em português para os motivos mais comuns de recusa ao copiar entre contas. */
export function crossAccountHint(msg: string): string {
  const m = msg.toLowerCase();
  if (/pixel|promoted_object|dataset/.test(m)) return `${msg} — Compartilhe o pixel com a conta de destino (Gerenciador de Negócios → Fontes de dados → Pixels → Atribuir ativos).`;
  if (/page|página|object_story|story/.test(m)) return `${msg} — A página do anúncio precisa estar liberada para a conta de destino (Gerenciador de Negócios → Contas → Páginas).`;
  if (/instagram/.test(m)) return `${msg} — A conta do Instagram precisa estar liberada para a conta de destino.`;
  return msg;
}

export class CrossAccountCopier {
  private readonly images = new Map<string, string>();
  private readonly videos = new Map<string, string>();
  private readonly out: CopyResult;

  constructor(private readonly c: MetaClient, private readonly target: string, private readonly sourceAccount: string, private readonly topStatus: 'ACTIVE' | 'PAUSED', private readonly pollMs = 5000, private readonly fx: MoneyConverter | null = null, private readonly pixelId: string | null = null) {
    this.out = { newId: '', campaignId: '', adsets: 0, ads: 0, failed: 0, firstError: null, warnings: [], targetAccountId: target };
    if (fx) this.out.fx = { ...fx, examples: [] };
  }

  /** Valor em dinheiro da Meta na moeda da conta de destino (convertido pela cotação do dia, se preciso). */
  private money(v: unknown): string {
    if (!this.fx) return String(v);
    const out = convertMetaMoney(String(v), this.fx.from, this.fx.to, this.fx.rate);
    const ex = this.out.fx!.examples;
    if (ex.length < 3) ex.push({ from: (Number(v) / metaOffset(this.fx.from)).toFixed(metaOffset(this.fx.from) === 1 ? 0 : 2), to: (Number(out) / metaOffset(this.fx.to)).toFixed(metaOffset(this.fx.to) === 1 ? 0 : 2) });
    return out;
  }

  private act() { return `/act_${this.target}`; }
  /** Mesma conta (ex.: duplicar trocando o pixel): imagens e vídeos já pertencem a ela. */
  private sameAccount() { return this.target === this.sourceAccount; }

  /** Objeto promovido do conjunto, trocando o pixel quando pedido. */
  private promoted(po: any): any {
    if (!po || !this.pixelId || !po.pixel_id) return po;
    const out = { ...po, pixel_id: this.pixelId };
    if (out.custom_conversion_id) {
      // conversão personalizada pertence ao pixel antigo: otimiza pelo evento padrão no pixel novo
      delete out.custom_conversion_id;
      out.custom_event_type ??= 'PURCHASE';
      this.warn('Conversões personalizadas são do pixel antigo: os conjuntos copiados otimizam pelo evento padrão (Compra) no pixel novo.');
    }
    return out;
  }
  private fail(e: unknown) { this.out.failed++; this.out.firstError ??= crossAccountHint((e as Error).message); }
  private warn(w: string) { if (!this.out.warnings.includes(w)) this.out.warnings.push(w); }

  async run(id: string, type: CopyType): Promise<CopyResult> {
    if (type === 'campaign') {
      const camp = await this.c.get(`/${id}`, { fields: CAMPAIGN_FIELDS });
      const newCamp = await this.createCampaign(camp, this.topStatus);
      this.out.newId = this.out.campaignId = newCamp;
      const adsets = live(await this.c.getAll(`/${id}/adsets`, { fields: 'id,effective_status', limit: '200' }, 5));
      for (const s of adsets) {
        try { await this.copyAdset(String(s.id), newCamp, camp); } catch (e) { this.fail(e); }
      }
      return this.out;
    }
    if (type === 'adset') {
      const src = await this.c.get(`/${id}`, { fields: 'campaign_id' });
      const camp = await this.c.get(`/${src.campaign_id}`, { fields: CAMPAIGN_FIELDS });
      const newCamp = await this.createCampaign(camp, this.topStatus);
      this.out.campaignId = newCamp;
      this.out.newId = await this.copyAdset(id, newCamp, camp);
      return this.out;
    }
    const ad = await this.c.get(`/${id}`, { fields: AD_FIELDS });
    const adset = await this.c.get(`/${ad.adset_id}`, { fields: ADSET_FIELDS });
    const camp = await this.c.get(`/${adset.campaign_id}`, { fields: CAMPAIGN_FIELDS });
    const newCamp = await this.createCampaign(camp, this.topStatus);
    this.out.campaignId = newCamp;
    const newAdset = await this.createAdset(adset, newCamp, camp);
    this.out.adsets++;
    this.out.newId = await this.copyAd(ad, newAdset);
    this.out.ads++;
    return this.out;
  }

  private async createCampaign(camp: any, status: 'ACTIVE' | 'PAUSED'): Promise<string> {
    const p: Record<string, string> = {
      name: String(camp.name ?? 'Campanha').slice(0, 400),
      objective: String(camp.objective),
      status,
      special_ad_categories: json(Array.isArray(camp.special_ad_categories) ? camp.special_ad_categories.filter((x: string) => x !== 'NONE') : []),
    };
    if (camp.buying_type) p.buying_type = String(camp.buying_type);
    if (Array.isArray(camp.special_ad_category_country) && camp.special_ad_category_country.length) p.special_ad_category_country = json(camp.special_ad_category_country);
    const cbo = !!(camp.daily_budget || camp.lifetime_budget);
    if (camp.daily_budget) p.daily_budget = this.money(camp.daily_budget);
    if (camp.lifetime_budget) p.lifetime_budget = this.money(camp.lifetime_budget);
    if (cbo && camp.bid_strategy) p.bid_strategy = String(camp.bid_strategy);
    if (!cbo) p.is_adset_budget_sharing_enabled = 'false'; // exigido pela Meta quando o orçamento fica nos conjuntos
    if (camp.spend_cap) p.spend_cap = this.money(camp.spend_cap);
    const r = await this.c.post(`${this.act()}/campaigns`, p);
    const nid = String(r?.id ?? '');
    if (!nid) throw new MetaApiError('A Meta não devolveu o ID da campanha criada.', null, 0);
    return nid;
  }

  /** Cria o conjunto na campanha nova (com o status de origem) e copia os anúncios dele. */
  private async copyAdset(adsetId: string, newCamp: string, camp: any): Promise<string> {
    const adset = await this.c.get(`/${adsetId}`, { fields: ADSET_FIELDS });
    const nid = await this.createAdset(adset, newCamp, camp);
    this.out.adsets++;
    const ads = live(await this.c.getAll(`/${adsetId}/ads`, { fields: AD_FIELDS, limit: '100' }, 5));
    for (const ad of ads) {
      try { await this.copyAd(ad, nid); this.out.ads++; } catch (e) { this.fail(e); }
    }
    return nid;
  }

  private async createAdset(s: any, newCamp: string, camp: any): Promise<string> {
    const cbo = !!(camp.daily_budget || camp.lifetime_budget);
    const p: Record<string, string> = {
      name: String(s.name ?? 'Conjunto').slice(0, 400),
      campaign_id: newCamp,
      status: statusOf(s.status),
    };
    for (const k of ['optimization_goal', 'billing_event', 'destination_type', 'pacing_type', 'dsa_beneficiary', 'dsa_payor'] as const) {
      if (s[k] != null) p[k] = Array.isArray(s[k]) ? json(s[k]) : String(s[k]);
    }
    if (!cbo) {
      if (s.daily_budget) p.daily_budget = this.money(s.daily_budget);
      if (s.lifetime_budget) p.lifetime_budget = this.money(s.lifetime_budget);
      if (s.bid_strategy) p.bid_strategy = String(s.bid_strategy);
    }
    if (s.bid_amount) p.bid_amount = this.money(s.bid_amount);
    if (s.bid_constraints) p.bid_constraints = json(s.bid_constraints);
    if (s.promoted_object) p.promoted_object = json(this.promoted(s.promoted_object));
    if (Array.isArray(s.attribution_spec) && s.attribution_spec.length) p.attribution_spec = json(s.attribution_spec);
    if (s.is_dynamic_creative) p.is_dynamic_creative = 'true';
    if (s.end_time && Date.parse(s.end_time) > Date.now() + 3600_000) p.end_time = String(s.end_time);
    if (s.lifetime_budget && !p.end_time) delete p.lifetime_budget; // orçamento total exige data de término futura
    const targeting = { ...(s.targeting ?? {}) };
    p.targeting = json(targeting);
    try {
      const r = await this.c.post(`${this.act()}/adsets`, p);
      return String(r.id);
    } catch (e) {
      // públicos personalizados/semelhantes pertencem à conta de origem: tenta de novo sem eles
      const hasAudiences = targeting.custom_audiences || targeting.excluded_custom_audiences;
      if (!(e instanceof MetaApiError) || !hasAudiences) throw e;
      delete targeting.custom_audiences; delete targeting.excluded_custom_audiences;
      p.targeting = json(targeting);
      const r = await this.c.post(`${this.act()}/adsets`, p);
      this.warn('Públicos personalizados/semelhantes são da conta de origem e foram retirados dos conjuntos copiados — recrie-os na conta de destino se precisar.');
      return String(r.id);
    }
  }

  private async copyAd(ad: any, newAdset: string): Promise<string> {
    const creativeId = await this.copyCreative(ad.creative ?? {});
    const r = await this.c.post(`${this.act()}/ads`, {
      name: String(ad.name ?? 'Anúncio').slice(0, 400),
      adset_id: newAdset,
      creative: json({ creative_id: creativeId }),
      status: statusOf(ad.status),
    });
    return String(r.id);
  }

  private async copyCreative(cr: any): Promise<string> {
    const base: Record<string, string> = { name: String(cr.name ?? 'Criativo').slice(0, 300) };
    if (cr.url_tags) base.url_tags = String(cr.url_tags);
    // 1º: o mesmo post (mantém curtidas/comentários). Criativo dinâmico (asset_feed_spec) não tem post fixo.
    const story = cr.effective_object_story_id ?? cr.object_story_id;
    // mesma conta (ex.: só trocando o pixel): reaproveita o próprio criativo — mesmo post, curtidas e comentários
    if (this.sameAccount() && cr.id) return String(cr.id);
    if (story && !cr.asset_feed_spec) {
      try {
        const r = await this.c.post(`${this.act()}/adcreatives`, { ...base, object_story_id: String(story) });
        return String(r.id);
      } catch (e) {
        if (!cr.object_story_spec) throw e;
        this.warn('Alguns anúncios não puderam usar o mesmo post na conta de destino e foram recriados (curtidas e comentários começam do zero).');
      }
    }
    if (!cr.object_story_spec && !cr.asset_feed_spec) throw new MetaApiError('O criativo deste anúncio não pode ser copiado para outra conta (sem post nem especificação de criativo).', null, 0);
    const p: Record<string, string> = { ...base };
    const media = (x: any) => (this.sameAccount() ? x : this.remapMedia(x));
    if (cr.object_story_spec) p.object_story_spec = json(await media(cr.object_story_spec));
    if (cr.asset_feed_spec) p.asset_feed_spec = json(await media(cr.asset_feed_spec));
    if (cr.degrees_of_freedom_spec) p.degrees_of_freedom_spec = json(cr.degrees_of_freedom_spec);
    const r = await this.c.post(`${this.act()}/adcreatives`, p);
    return String(r.id);
  }

  /** Imagens (hash) e vídeos (id) pertencem à conta de origem: copia cada um para a conta de destino. */
  private async remapMedia(node: any, key = ''): Promise<any> {
    if (Array.isArray(node)) return Promise.all(node.map((x) => this.remapMedia(x, key)));
    if (!node || typeof node !== 'object') return node;
    const out: any = {};
    for (const [k, v] of Object.entries(node)) {
      if ((k === 'image_hash' || (k === 'hash' && key === 'images')) && typeof v === 'string') out[k] = await this.copyImage(v);
      else if (k === 'video_id' && (typeof v === 'string' || typeof v === 'number')) out[k] = await this.copyVideo(String(v));
      else if (k === 'image_url' && (node as any).image_hash) continue; // o hash novo já basta
      else out[k] = await this.remapMedia(v, k);
    }
    return out;
  }

  private async copyImage(hash: string): Promise<string> {
    const hit = this.images.get(hash);
    if (hit) return hit;
    const r = await this.c.post(`${this.act()}/adimages`, { copy_from: json({ source_account_id: this.sourceAccount, hash }) });
    const images = r?.images ?? {};
    const first: any = Object.values(images)[0];
    const nh = String(first?.hash ?? '');
    if (!nh) throw new MetaApiError('A Meta não copiou a imagem do anúncio para a conta de destino.', null, 0);
    this.images.set(hash, nh);
    return nh;
  }

  private async copyVideo(id: string): Promise<string> {
    const hit = this.videos.get(id);
    if (hit) return hit;
    const src = await this.c.get(`/${id}`, { fields: 'source,title' });
    if (!src?.source) throw new MetaApiError('Não foi possível ler o vídeo do anúncio para copiar.', null, 0);
    const r = await this.c.post(`${this.act()}/advideos`, { file_url: String(src.source), ...(src.title ? { title: String(src.title).slice(0, 200) } : {}) });
    const nid = String(r?.id ?? '');
    if (!nid) throw new MetaApiError('A Meta não copiou o vídeo do anúncio para a conta de destino.', null, 0);
    // o vídeo precisa terminar de processar antes de virar anúncio (até ~60 s)
    for (let i = 0; i < 12; i++) {
      const st = await this.c.get(`/${nid}`, { fields: 'status' }).catch(() => null);
      const s = String(st?.status?.video_status ?? '').toLowerCase();
      if (s === 'ready') break;
      if (s === 'error') throw new MetaApiError('A Meta não conseguiu processar o vídeo copiado.', null, 0);
      await new Promise((res) => setTimeout(res, this.pollMs));
    }
    this.videos.set(id, nid);
    return nid;
  }
}
