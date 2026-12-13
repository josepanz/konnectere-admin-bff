/** `{ [key]: value }` si `value` es verdadero; si no, `{}` (para spreads sin ternarios repetidos). */
export function opt<K extends string, V>(
  key: K,
  value: V | null | undefined | '' | false,
): Partial<Record<K, V>> {
  return value ? ({ [key]: value } as Record<K, V>) : {};
}
