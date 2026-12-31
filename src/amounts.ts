import { TESTNET_USDC_DECIMALS } from './testnet-constants.js'

const SCALE = 10n ** BigInt(TESTNET_USDC_DECIMALS)
const DECIMAL_PATTERN = /^(0|[1-9]\d*)(?:\.(\d{1,7}))?$/

/** Convert a non-negative decimal USDC string (up to 7 decimals) to stroops. */
export function decimalToStroops(value: string): bigint {
  const normalized = value.trim()
  const match = DECIMAL_PATTERN.exec(normalized)
  if (!match) throw new Error('Amount must be a non-negative decimal with at most 7 decimal places.')
  const whole = BigInt(match[1]!)
  const fraction = (match[2] ?? '').padEnd(TESTNET_USDC_DECIMALS, '0')
  return whole * SCALE + BigInt(fraction || '0')
}

/** Parse a strictly positive USDC decimal string to stroops. */
export function parsePositiveUsdc(value: string): bigint {
  const stroops = decimalToStroops(value)
  if (stroops <= 0n) throw new Error('Amount must be greater than zero.')
  return stroops
}

/** Format atomic stroops as a compact decimal USDC string. */
export function formatStroops(stroops: bigint): string {
  const sign = stroops < 0n ? '-' : ''
  const absolute = stroops < 0n ? -stroops : stroops
  const whole = absolute / SCALE
  const fraction = (absolute % SCALE).toString().padStart(TESTNET_USDC_DECIMALS, '0').replace(/0+$/, '')
  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`
}

/**
 * MPP request amounts are atomic base units (strings). If a decimal string is
 * supplied instead (for example the configured fallback price), keep it as-is.
 */
export function formatUsdcAmount(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (/^\d+$/.test(raw)) return formatStroops(BigInt(raw))
  return raw
}
