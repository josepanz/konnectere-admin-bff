import { describe, expect, it } from 'vitest';
import { stripTrailingSlashes } from './strip-slashes.js';

describe('stripTrailingSlashes', () => {
  it('quita todas las barras finales y conserva el resto', () => {
    expect(stripTrailingSlashes('https://app.test///')).toBe('https://app.test');
    expect(stripTrailingSlashes('https://app.test/a/b')).toBe('https://app.test/a/b');
    expect(stripTrailingSlashes('///')).toBe('');
    expect(stripTrailingSlashes('')).toBe('');
  });

  it('es lineal con entradas patológicas', () => {
    const input = `${'/'.repeat(200_000)}x`;
    const started = Date.now();
    expect(stripTrailingSlashes(input)).toBe(input);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
