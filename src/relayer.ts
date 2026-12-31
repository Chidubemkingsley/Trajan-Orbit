import { StrKey } from '@stellar/stellar-sdk'

export type RelayerParams = { func: string; auth: string[] } | { xdr: string }

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
const MAX_PAYLOAD_CHARS = 200_000
const MAX_AUTH_ENTRIES = 64

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isBase64Payload = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_PAYLOAD_CHARS &&
  BASE64_PATTERN.test(value)

export function validateRelayerPayload(body: unknown): { ok: true; params: RelayerParams } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: 'invalid relayer payload' }
  const hasFunc = body.func !== undefined
  const hasAuth = body.auth !== undefined
  const hasXdr = body.xdr !== undefined
  if (hasFunc || hasAuth) {
    if (hasXdr) return { ok: false, error: 'payload must contain either func/auth or xdr, not both' }
    if (!isBase64Payload(body.func)) return { ok: false, error: 'func must be a base64 host-function XDR string' }
    if (!Array.isArray(body.auth) || body.auth.length > MAX_AUTH_ENTRIES) {
      return { ok: false, error: 'auth must be an array of base64 authorization entry XDR strings' }
    }
    if (!body.auth.every(isBase64Payload)) {
      return { ok: false, error: 'each auth entry must be a base64 authorization entry XDR string' }
    }
    return { ok: true, params: { func: body.func, auth: body.auth as string[] } }
  }
  if (hasXdr) {
    if (!isBase64Payload(body.xdr)) return { ok: false, error: 'xdr must be a base64 transaction envelope XDR string' }
    return { ok: true, params: { xdr: body.xdr } }
  }
  return { ok: false, error: 'missing relayer transaction payload' }
}

function collectObjects(payload: unknown): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = []
  const queue: unknown[] = [payload]
  const seen = new Set<unknown>()
  while (queue.length && objects.length < 12) {
    const current = queue.shift()
    if (!isRecord(current) || seen.has(current)) continue
    seen.add(current)
    objects.push(current)
    for (const key of ['data', 'result', 'response']) {
      if (current[key] !== undefined) queue.push(current[key])
    }
  }
  return objects
}

const firstString = (objects: Record<string, unknown>[], keys: string[]): string | undefined => {
  for (const object of objects) {
    for (const key of keys) {
      const value = object[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  return undefined
}

function errorMessage(objects: Record<string, unknown>[], payload: unknown): string | undefined {
  for (const object of objects) {
    if (typeof object.message === 'string' && object.message.trim()) return object.message.trim()
    if (typeof object.error === 'string' && object.error.trim() && !/^[A-Z][A-Z0-9_:-]+$/.test(object.error.trim())) {
      return object.error.trim()
    }
    if (isRecord(object.error) && typeof object.error.message === 'string' && object.error.message.trim()) {
      return object.error.message.trim()
    }
  }
  if (typeof payload === 'string' && payload.trim()) return payload.trim().slice(0, 500)
  return undefined
}

function errorCode(objects: Record<string, unknown>[]): string | undefined {
  for (const object of objects) {
    if (typeof object.errorCode === 'string' && object.errorCode.trim()) return object.errorCode.trim()
    if (typeof object.code === 'string' && object.code.trim()) return object.code.trim()
    if (isRecord(object.error) && typeof object.error.code === 'string' && object.error.code.trim()) {
      return object.error.code.trim()
    }
    if (typeof object.error === 'string' && /^[A-Z][A-Z0-9_:-]+$/.test(object.error.trim())) return object.error.trim()
  }
  return undefined
}

/**
 * Normalize the OpenZeppelin Channels / Relayer response to the flat shape
 * expected by Smart Account Kit's RelayerClient (`{ success, hash, ... }`).
 */
export function normalizeRelayerResponse(upstreamStatus: number, payload: unknown): {
  status: number
  body: Record<string, unknown>
} {
  const objects = collectObjects(payload)
  const rawHash = firstString(objects, ['hash', 'txHash', 'transactionHash'])
  const hash = rawHash && /^[0-9a-fA-F]{64}$/.test(rawHash) ? rawHash : undefined
  const transactionId = firstString(objects, ['transactionId'])
  const status = firstString(objects, ['status', 'state'])
  const explicitFailure = objects.some((object) => object.success === false)
  const explicitSuccess = objects.some((object) => object.success === true)
  const httpOk = upstreamStatus >= 200 && upstreamStatus < 300
  const message = errorMessage(objects, payload)
  const code = errorCode(objects)

  if (httpOk && !explicitFailure && hash && (explicitSuccess || !message)) {
    return {
      status: 200,
      body: {
        success: true,
        hash,
        ...(status ? { status } : {}),
        ...(transactionId ? { transactionId } : {}),
      },
    }
  }

  if (!httpOk || explicitFailure || message || code) {
    const failureStatus = upstreamStatus >= 400 ? upstreamStatus : 502
    return {
      status: failureStatus,
      body: {
        success: false,
        error: message ?? (code ? `Relayer rejected the request (${code})` : `Relayer returned HTTP ${upstreamStatus}.`),
        ...(code ? { errorCode: code } : {}),
      },
    }
  }

  return {
    status: 502,
    body: { success: false, error: 'Relayer response did not include a valid Stellar transaction hash.' },
  }
}

export function isValidRelayerBaseUrl(value: string | undefined): boolean {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
  } catch {
    return false
  }
}

export { StrKey }
