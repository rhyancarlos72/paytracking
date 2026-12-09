import { describe, expect, it } from 'vitest';
import { snippets } from '../src/pixels/routes.js';

const pixel = { public_key: 'pt_px_abc', meta_pixel_id: '1234567890123', currency: 'BRL', country: 'BR', ic_rule_type: 'none', ic_rule_value: null } as any;

describe('snippets de instalação (connect rate)', () => {
  it('a página de vendas dispara o PageView da Meta no próprio snippet, antes do pixel.js', () => {
    const s = snippets('https://paytracking.com.br', pixel);
    for (const code of [s.salesPage, s.salesPageWithClickIc, s.checkoutPage]) {
      expect(code).toContain('<link rel="preconnect" href="https://connect.facebook.net">');
      const boot = code.indexOf('fbevents.js');
      const pv = code.indexOf('"PageView"');
      const pixelJs = code.indexOf('/pixel.js');
      expect(boot).toBeGreaterThan(0);
      expect(pv).toBeGreaterThan(boot);
      expect(pixelJs).toBeGreaterThan(pv); // o pixel.js vem depois e reaproveita o event_id (window.__ptpv)
      expect(code).toContain('if(!w.fbq)'); // não carrega a Meta duas vezes se a página já tiver o Pixel
      expect(code).toContain('"1234567890123"');
    }
  });

  it('executa sem erro e registra o event_id do PageView', () => {
    const s = snippets('https://paytracking.com.br', pixel).salesPage;
    const js = /<script>(.*)<\/script>/.exec(s)![1]!;
    const head = { appendChild: () => {} };
    const w: any = { crypto: { randomUUID: () => 'uuid-1' } };
    const d = { createElement: () => ({ setAttribute() {} }), getElementsByTagName: () => [], head };
    new Function('window', 'document', js)(w, d);
    expect(w.__ptpv).toEqual({ '1234567890123': 'uuid-1' });
    expect(w.fbq.disablePushState).toBe(true); // sem PageView automático sem event_id ao clicar em #âncora
    expect(w.fbq.queue.map((a: IArguments) => Array.from(a))).toEqual([
      ['init', '1234567890123', {}], // sem localStorage (ambiente de teste): init sem dados
      ['trackSingle', '1234567890123', 'PageView', {}, { eventID: 'uuid-1' }],
    ]);
  });
});

describe('snippet colado duas vezes', () => {
  it('só o primeiro dispara o PageView e carrega o pixel.js', () => {
    const s = snippets('https://paytracking.com.br', pixel).salesPage;
    const js = /<script>(.*)<\/script>/.exec(s)![1]!;
    const appended: unknown[] = [];
    const head = { appendChild: (x: unknown) => appended.push(x) };
    let n = 0;
    const w: any = { crypto: { randomUUID: () => `uuid-${++n}` } };
    const d = { createElement: () => ({ setAttribute() {} }), getElementsByTagName: () => [], head };
    const run = new Function('window', 'document', js);
    run(w, d);
    run(w, d);
    const pvs = w.fbq.queue.map((a: IArguments) => Array.from(a)).filter((a: unknown[]) => a[2] === 'PageView');
    expect(pvs).toHaveLength(1);
    expect(appended).toHaveLength(2); // fbevents.js + pixel.js, uma vez cada
  });
});
