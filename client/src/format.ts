import type { Contract } from '@click-trading/shared';

/** With thousands separators, e.g. "15,873.41". */
export function plain(value: number, digits = 2): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
}

/** Signed, e.g. "+12.50". A dash means the server has no value to give. */
export function signed(value: number | null, digits = 2): string {
  if (value === null) return '–';
  return value.toLocaleString(undefined, {
    minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: 'exceptZero',
  });
}

export function pnlClass(value: number | null): string {
  if (!value) return '';
  return value > 0 ? 'gain' : 'loss';
}

/** Prices arrive as whole numbers of steps. Shown as card values, e.g. "11.25". */
export function showPrice(steps: number, { step }: Contract): string {
  return plain(steps * step, Number.isInteger(step) ? 0 : 2);
}
