import { build } from 'esbuild';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
// Bundle autossuficiente: pacotes do workspace e dependências npm embutidos, para que a pasta
// dist rode sozinha (hospedagens por painel podem publicar só a pasta de saída, sem node_modules).
await build({
  entryPoints: { server: 'src/server.ts', worker: 'src/worker-main.ts', 'scripts/migrate': 'src/scripts/migrate.ts', 'scripts/import-legacy': 'src/scripts/import-legacy.ts', 'scripts/check-pending': 'src/scripts/check-pending.ts', 'scripts/check-event-quality': 'src/scripts/check-event-quality.ts', 'scripts/db-summary': 'src/scripts/db-summary.ts', 'scripts/check-purchase-latency': 'src/scripts/check-purchase-latency.ts', 'scripts/check-daily-health': 'src/scripts/check-daily-health.ts', 'scripts/check-fbc': 'src/scripts/check-fbc.ts', 'scripts/check-adsets': 'src/scripts/check-adsets.ts', 'scripts/check-hourly': 'src/scripts/check-hourly.ts', 'scripts/check-funnel-window': 'src/scripts/check-funnel-window.ts', 'scripts/check-pixel-currency': 'src/scripts/check-pixel-currency.ts', 'scripts/check-account': 'src/scripts/check-account.ts', 'scripts/check-customer': 'src/scripts/check-customer.ts', 'scripts/check-billing': 'src/scripts/check-billing.ts', 'scripts/check-tenancy': 'src/scripts/check-tenancy.ts', 'scripts/check-platform-health': 'src/scripts/check-platform-health.ts', 'scripts/check-campaigns': 'src/scripts/check-campaigns.ts', 'scripts/check-pixel-swap': 'src/scripts/check-pixel-swap.ts', 'scripts/check-monthly': 'src/scripts/check-monthly.ts' },
  outdir: 'dist', bundle: true, platform: 'node', target: 'node22', format: 'esm', sourcemap: true,
  // pg-native é opcional no pg (só carregado se pedido); cpu-features é opcional no ssh2/mysql2
  external: ['pg-native', 'cpu-features'], logLevel: 'info',
  plugins: [{
    name: 'workspace-inline',
    setup(b) { b.onResolve({ filter: /^@pt\// }, (a) => ({ path: new URL(`../../packages/${a.path.slice(4)}/src/index.ts`, import.meta.url).pathname })); },
  }],
  banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
});
cpSync('../../packages/db/migrations', 'dist/migrations', { recursive: true });
// painel, página de vendas para o servidor (ssr) e pixel junto do servidor (o app procura primeiro em dist/web e dist/pixel)
for (const [from, to] of [['../web/dist', 'dist/web'], ['../web/dist-ssr', 'dist/ssr'], ['../../packages/pixel/dist', 'dist/pixel']]) {
  rmSync(to, { recursive: true, force: true });
  if (existsSync(from)) cpSync(from, to, { recursive: true });
  else console.warn(`aviso: ${from} não existe — rode o build completo (pnpm run build) na raiz`);
}
// versões comprimidas (.br e .gz) dos arquivos de texto do painel: o servidor entrega a menor que o navegador aceita.
// No VPS ninguém comprime no caminho (a hospedagem antiga comprimia sozinha) e o JS/CSS ia ~3x maior.
const TEXT = /\.(js|mjs|css|html|svg|json|webmanifest|txt|xml|map)$/i;
let saved = 0;
const compressDir = (dir) => {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const f = `${dir}/${name}`;
    if (statSync(f).isDirectory()) { compressDir(f); continue; }
    if (!TEXT.test(name) || statSync(f).size < 1024) continue;
    const raw = readFileSync(f);
    const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
    const gz = gzipSync(raw, { level: 9 });
    if (br.length < raw.length * 0.9) writeFileSync(`${f}.br`, br);
    if (gz.length < raw.length * 0.9) writeFileSync(`${f}.gz`, gz);
    saved += raw.length - br.length;
  }
};
compressDir('dist/web');
console.log(`server: painel comprimido (${Math.round(saved / 1024)} KB a menos com brotli)`);
// a pasta dist publicada sozinha continua ESM e com `npm start`
writeFileSync('dist/package.json', JSON.stringify({ name: 'paytracking-server', private: true, type: 'module', scripts: { start: 'node server.js' } }, null, 2) + '\n');
console.log('server: build ok');
