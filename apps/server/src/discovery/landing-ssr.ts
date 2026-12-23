import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { esc } from '../legal/pages.js';

interface Plan { priceMinor: number; currency: string; trialDays: number }
interface ManifestChunk { file: string; imports?: string[]; assets?: string[]; css?: string[] }
/** `root`: a <div id="root"> já com a página; `head`: capa e fonte, buscadas primeiro; `modules`: o JavaScript, depois do CSS. */
export interface LandingSsr { root: string; head: string; modules: string }

const join = (t: string[]) => t.map((x) => `    ${x}\n`).join('');
const POSTER = '/vsl/poster.webp';

/**
 * Monta a página de vendas uma vez, na subida (preço e dias de teste só mudam com a configuração).
 * Sem os arquivos do build (testes, desenvolvimento) ou com qualquer erro devolve null e o site segue
 * como antes: o navegador desenha a página.
 */
export async function loadLandingSsr(webDir: string, ssrFiles: string[], plan: Plan, onError: (e: unknown) => void): Promise<LandingSsr | null> {
  const file = ssrFiles.find((f) => existsSync(f));
  if (!file) return null;
  try {
    const { renderLanding } = await import(pathToFileURL(file).href) as { renderLanding: (p: Plan) => string };
    const html = renderLanding(plan);
    const tags = [`<link rel="preload" as="image" href="${POSTER}" type="image/webp" fetchpriority="high" />`];
    const mods: string[] = [];
    const manifestFile = path.join(webDir, '.vite', 'manifest.json');
    if (existsSync(manifestFile)) {
      const m = JSON.parse(readFileSync(manifestFile, 'utf8')) as Record<string, ManifestChunk>;
      const font = Object.values(m).flatMap((c) => [c.file, ...(c.assets ?? [])]).find((f) => /outfit-latin-wght[^/]*\.woff2$/.test(f));
      if (font) tags.push(`<link rel="preload" as="font" type="font/woff2" href="/${font}" crossorigin />`);
      const seen = new Set<string>();
      const walk = (k: string) => { if (seen.has(k) || !m[k]) return; seen.add(k); m[k].imports?.forEach(walk); };
      walk('index.html'); // estes o index.html já carrega
      const known = new Set(seen);
      walk('src/pages/landing.tsx');
      for (const k of seen) if (!known.has(k)) mods.push(`<link rel="modulepreload" crossorigin href="/${m[k]!.file}" />`);
    }
    return { root: `<div id="root" data-prerender data-plan="${esc(JSON.stringify(plan))}">${html}</div>`, head: join(tags), modules: join(mods) };
  } catch (e) {
    onError(e);
    return null;
  }
}
