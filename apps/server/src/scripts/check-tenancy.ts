import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';

/**
 * Conferência avulsa (somente leitura): separação entre contas no banco de produção.
 * Procura registros "cruzados" — uma linha de uma conta apontando para pixel/integração/venda de outra.
 * Tudo deve dar zero. Imprime só contagens (nenhum dado de cliente).
 *   node --env-file=.env dist/scripts/check-tenancy.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const out = (o: unknown) => console.log(JSON.stringify(o));

const checks: Record<string, string> = {
  vendaComPixelDeOutraConta: `SELECT count(*) FROM payments p JOIN pixels x ON x.id = p.pixel_id WHERE x.org_id <> p.org_id`,
  vendaComIntegracaoDeOutraConta: `SELECT count(*) FROM payments p JOIN integrations i ON i.id = p.integration_id WHERE i.org_id <> p.org_id`,
  integracaoComPixelDeOutraConta: `SELECT count(*) FROM integrations i JOIN pixels x ON x.id = i.default_pixel_id WHERE x.org_id <> i.org_id`,
  eventoComPixelDeOutraConta: `SELECT count(*) FROM tracking_events e JOIN pixels x ON x.id = e.pixel_id WHERE x.org_id <> e.org_id`,
  envioMetaComPixelDeOutraConta: `SELECT count(*) FROM capi_outbox o JOIN pixels x ON x.id = o.pixel_id WHERE x.org_id <> o.org_id`,
  webhookComIntegracaoDeOutraConta: `SELECT count(*) FROM webhook_receipts w JOIN integrations i ON i.id = w.integration_id WHERE i.org_id <> w.org_id`,
  webhookComVendaDeOutraConta: `SELECT count(*) FROM webhook_receipts w JOIN payments p ON p.id = w.payment_id WHERE p.org_id <> w.org_id`,
  sessaoEmContaSemAcesso: `SELECT count(*) FROM sessions s WHERE s.active_org_id IS NOT NULL AND s.revoked_at IS NULL AND s.expires_at > now()
                             AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = s.user_id AND m.org_id = s.active_org_id)`,
  metaDeOutraPessoa: `SELECT count(*) FROM meta_connections c WHERE c.connected_by IS NOT NULL
                        AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = c.connected_by AND m.org_id = c.org_id)`,
  contaDeAnuncioRepetidaEmContas: `SELECT count(*) FROM (SELECT selected_ad_account_id FROM meta_connections WHERE selected_ad_account_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1) t`,
  chavePixelRepetida: `SELECT count(*) FROM (SELECT public_key FROM pixels GROUP BY 1 HAVING count(*) > 1) t`,
  tokenIntegracaoRepetido: `SELECT count(*) FROM (SELECT token_hash, provider FROM integrations GROUP BY 1, 2 HAVING count(*) > 1) t`,
};
const res: Record<string, number> = {};
for (const [k, q] of Object.entries(checks)) {
  try { res[k] = Number((await pool.query(q)).rows[0].count); } catch (e) { res[k] = -1; out({ erro: k, msg: String(e).slice(0, 160) }); }
}
out({ cruzamentos: res });
const g = await pool.query(`SELECT (SELECT count(*) FROM organizations)::int AS contas, (SELECT count(*) FROM users)::int AS usuarios,
  (SELECT count(*) FROM users WHERE is_platform_admin)::int AS admins_plataforma,
  (SELECT count(*) FROM (SELECT user_id FROM memberships GROUP BY 1 HAVING count(*) > 1) t)::int AS usuarios_em_mais_de_uma_conta,
  (SELECT count(*) FROM (SELECT org_id FROM memberships GROUP BY 1 HAVING count(*) > 1) t)::int AS contas_com_mais_de_um_membro`);
out({ geral: g.rows[0] });
// contas com mais de um membro: quem entrou por convite (para conferir que não há gente estranha)
const multi = await pool.query(`SELECT o.name AS conta, array_agg(m.role ORDER BY m.role) AS papeis FROM memberships m JOIN organizations o ON o.id = m.org_id
  GROUP BY o.id, o.name HAVING count(*) > 1`);
out({ contasCompartilhadas: multi.rows });
await pool.end();
