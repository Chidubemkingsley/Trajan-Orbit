const STORAGE_KEY = 'trajan-orbit-admin-token'
const COOKIE_NAME = 'orbit_admin'

const readStoredToken = (): string => {
  try {
    return window.localStorage.getItem(STORAGE_KEY)?.trim() ?? ''
  } catch {
    return ''
  }
}

const readCookieToken = (): string => {
  try {
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`))
    return match?.[1] ? decodeURIComponent(match[1]) : ''
  } catch {
    return ''
  }
}

export function getAdminToken(): string {
  return readStoredToken() || readCookieToken()
}

/**
 * Persist the optional hosted-deployment admin token in this browser and set a
 * Strict same-site cookie so Smart Account Kit's relayer fetch also carries it.
 */
export function setAdminToken(token: string): void {
  const value = token.trim()
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, value)
    else window.localStorage.removeItem(STORAGE_KEY)
  } catch {}
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = value
      ? `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; SameSite=Strict; Max-Age=31536000${secure}`
      : `${COOKIE_NAME}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Strict; Max-Age=0${secure}`
  } catch {}
}

/** Re-apply the stored token cookie when navigating to another page. */
export function syncAdminToken(): string {
  const token = getAdminToken()
  if (token) setAdminToken(token)
  return token
}

export function adminHeaders(headers?: HeadersInit): Headers {
  const next = new Headers(headers)
  const token = getAdminToken()
  if (token) next.set('x-orbit-admin-token', token)
  return next
}

export function adminFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return fetch(input, { ...init, headers: adminHeaders(init?.headers) })
}
