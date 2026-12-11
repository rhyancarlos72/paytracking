import { describe, expect, it } from 'vitest';
import { snippets } from '../src/pixels/routes.js';

const pixel = { public_key: 'pt_px_abc', meta_pixel_id: '1234567890123', currency: 'BRL', country: 'BR', ic_rule_type: 'none', ic_rule_value: null } as any;
const inline = (s: string) => /<script>\n([\s\S]*?)\n<\/script>/.exec(s)![1]!;

describe('snippets de instalação (connect rate)', () => {
  it('a página de vendas dispara o PageView da Meta no próprio snippet, antes do pixel.js', () => {
    const s = snippets('https://paytracking.com.br', pixel);
    for (const code of [s.salesPage, s.salesPageWithClickIc, s.checkoutPage]) {
      expect(code).toContain('<link rel="preconnect" href="https://paytracking.com.br" crossorigin>');
      const boot = code.indexOf('fbevents.js');
      const pv = code.indexOf('"PageView"');
      const pixelJs = code.indexOf('/pixel.js');
      expect(boot).toBeGreaterThan(0);
      expect(pv).toBeGreaterThan(boot);
      expect(pixelJs).toBeGreaterThan(pv); // o pixel.js vem depois e reaproveita o event_id (window.__ptpv)
      expect(code).toContain('if(!w.fbq)'); // não carrega a Meta duas vezes se a página já tiver o Pixel
      expect(code).toContain('"1234567890123"');
      expect(code).not.toContain('disablePushState');
      expect(code.length).toBeLessThan(1100);
    }
  });

  it('o pixel.js é uma tag comum, com os atributos visíveis e sem os padrões', () => {
    const s = snippets('https://paytracking.com.br', pixel);
    expect(s.salesPage).toContain('<script async crossorigin="anonymous" src="https://paytracking.com.br/pixel.js" data-key="pt_px_abc" data-pixel-id="1234567890123"></script>');
    expect(s.salesPageWithClickIc).toContain(' data-ic-click="1"></script>');
    expect(s.checkoutPage).toContain(' data-ic-onload="1"></script>');
    expect(s.salesPage).not.toMatch(/data-endpoint|data-currency|data-country/);
    const usd = snippets('https://paytracking.com.br', { ...pixel, currency: 'USD', country: 'US', ic_rule_type: 'contains', ic_rule_value: 'pay.x.com/?a="b"' });
    expect(usd.salesPageWithClickIc).toContain('data-currency="USD" data-country="US" data-ic-click="1" data-ic-rule="contains" data-ic-value="pay.x.com/?a=&quot;b&quot;"');
  });

  it('executa sem erro e registra o event_id do PageView', () => {
    const js = inline(snippets('https://paytracking.com.br', pixel).salesPage);
    const head = { appendChild: () => {} };
    const w: any = { crypto: { randomUUID: () => 'uuid-1' } };
    const d = { createElement: () => ({}), head };
    new Function('window', 'document', js)(w, d);
    expect(w.__ptpv).toEqual({ '1234567890123': 'uuid-1' });
    expect(w.fbq.disablePushState).toBeUndefined();
    expect(w.fbq.queue.map((a: IArguments) => Array.from(a))).toEqual([
      ['init', '1234567890123', {}], // sem localStorage (ambiente de teste): init sem dados
      ['trackSingle', '1234567890123', 'PageView', {}, { eventID: 'uuid-1' }],
    ]);
  });

  it('usa o mesmo external_id do pixel.js (localStorage pt_xid)', () => {
    const js = inline(snippets('https://paytracking.com.br', pixel).salesPage);
    const w: any = { crypto: { randomUUID: () => 'uuid-1' }, localStorage: { pt_xid: 'xid-guardado' } };
    new Function('window', 'document', js)(w, { createElement: () => ({}), head: { appendChild() {} } });
    expect(Array.from(w.fbq.queue[0])).toEqual(['init', '1234567890123', { external_id: 'xid-guardado' }]);
  });
});

describe('snippet colado duas vezes', () => {
  it('só o primeiro dispara o PageView e carrega a Meta', () => {
    const js = inline(snippets('https://paytracking.com.br', pixel).salesPage);
    const appended: unknown[] = [];
    let n = 0;
    const w: any = { crypto: { randomUUID: () => `uuid-${++n}` } };
    const d = { createElement: () => ({}), head: { appendChild: (x: unknown) => appended.push(x) } };
    const run = new Function('window', 'document', js);
    run(w, d);
    run(w, d);
    const pvs = w.fbq.queue.map((a: IArguments) => Array.from(a)).filter((a: unknown[]) => a[2] === 'PageView');
    expect(pvs).toHaveLength(1);
    expect(appended).toHaveLength(1); // fbevents.js uma vez (o pixel.js repetido não faz nada: __ptpxrun)
  });
});
