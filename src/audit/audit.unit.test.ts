import { describe, expect, it } from 'vitest';
import { auditEventBody, redactMetadata } from './audit.dto.js';
import { csvCell, csvRow } from './csv.js';

describe('csv', () => {
  it('escapa comillas, comas y saltos', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('di "hola"')).toBe('"di ""hola"""');
    expect(csvCell('l1\nl2')).toBe('"l1\nl2"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(5)).toBe('5');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });
  it('neutraliza inyección de fórmulas', () => {
    for (const bad of ['=1+1', '+SUM(A1)', '-2', '@cmd', '\tx']) {
      expect(csvCell(bad).startsWith("'")).toBe(true);
    }
  });
  it('termina cada fila en CRLF', () => {
    expect(csvRow(['a', 'b'])).toBe('a,b\r\n');
  });
});

describe('redactMetadata', () => {
  it('oculta claves sensibles en cualquier nivel y acota profundidad', () => {
    const out = redactMetadata({
      a: { password: 'x', Token: 'y', ok: 1 },
      list: [{ secret: 's' }],
    });
    expect(out).toEqual({
      a: { password: '[redacted]', Token: '[redacted]', ok: 1 },
      list: [{ secret: '[redacted]' }],
    });
    let deep: unknown = 'fin';
    for (let i = 0; i < 10; i += 1) deep = { n: deep };
    expect(JSON.stringify(redactMetadata(deep))).toContain('[truncated]');
  });
});

describe('auditEventBody', () => {
  const ok = {
    actor: { userId: 'u', provider: 'p' },
    action: 'a.b',
    resource: { type: 't' },
    module: 'crm',
    outcome: 'success',
    occurredAt: '2026-01-01T00:00:00Z',
  };
  it('acepta el mínimo y rechaza metadata gigante', () => {
    expect(auditEventBody.safeParse(ok).success).toBe(true);
    expect(auditEventBody.safeParse({ ...ok, metadata: { x: 'a'.repeat(9000) } }).success).toBe(
      false,
    );
  });
});
