import type { Ctx } from '../context.js';

export interface NotifyStyle { title: string | null; label: string | null }
export const DEFAULT_SALE_TITLE = 'Venda aprovada! 🔥';

/** Título/assinatura personalizados da organização; sem a coluna (migração pendente) volta ao padrão. */
export async function getNotifyStyle(ctx: Ctx, orgId: string): Promise<NotifyStyle> {
  try {
    const r = await ctx.db.query<{ notify_title: string | null; notify_label: string | null }>(
      'SELECT notify_title, notify_label FROM organizations WHERE id = $1', [orgId]);
    return { title: r.rows[0]?.notify_title || null, label: r.rows[0]?.notify_label || null };
  } catch (e) {
    if ((e as { code?: string }).code === '42703') return { title: null, label: null };
    throw e;
  }
}

/**
 * Texto do push de venda. A assinatura (ex.: "@rhyan.alb") substitui o nome do pixel e aparece também
 * no modo privado, porque foi o próprio usuário que escolheu mostrá-la.
 */
export function saleTexts(style: NotifyStyle, amount: string, pixelName: string | null, provider: string) {
  const title = style.title ?? DEFAULT_SALE_TITLE;
  return {
    title,
    body: `${amount} • ${style.label ?? pixelName ?? provider}`,
    privateBody: `${amount} • ${style.label ?? provider}`,
  };
}
