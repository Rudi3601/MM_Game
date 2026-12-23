/** Signed, e.g. "+12.50". A dash means the server has no value to give. */
export function signed(value: number | null, digits = 2): string {
  if (value === null) return '–';
  return (value > 0 ? '+' : '') + value.toFixed(digits);
}

export function pnlClass(value: number | null): string {
  if (!value) return '';
  return value > 0 ? 'gain' : 'loss';
}
