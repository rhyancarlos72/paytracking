import { describe, expect, it } from 'vitest';
import { isHashOnlyChange } from '../src/shared.js';

describe('isHashOnlyChange', () => {
  const base = 'https://kit.pacotespremium.com/?utm_source=x';
  it('âncora nova na mesma página', () => {
    expect(isHashOnlyChange(base, `${base}#oferta`)).toBe(true);
    expect(isHashOnlyChange(`${base}#oferta`, base)).toBe(true);
    expect(isHashOnlyChange(`${base}#a`, '#b')).toBe(true);
  });
  it('caminho, parâmetros ou nada mudou: não é só âncora', () => {
    expect(isHashOnlyChange(base, 'https://kit.pacotespremium.com/obrigado')).toBe(false);
    expect(isHashOnlyChange(base, 'https://kit.pacotespremium.com/?utm_source=y#oferta')).toBe(false);
    expect(isHashOnlyChange(`${base}#oferta`, `${base}#oferta`)).toBe(false);
  });
  it('roteador de hash (#/ e #!) é página nova', () => {
    expect(isHashOnlyChange(base, `${base}#/checkout`)).toBe(false);
    expect(isHashOnlyChange(`${base}#/a`, `${base}#oferta`)).toBe(false);
    expect(isHashOnlyChange(base, `${base}#!rota`)).toBe(false);
  });
});
