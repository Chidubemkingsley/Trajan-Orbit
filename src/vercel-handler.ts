import { createOrbitRuntime, type OrbitRuntime, type OrbitRuntimeOptions } from './app.js'

export type VercelHandlerOptions = {
  env?: NodeJS.ProcessEnv
  createRuntime?: (options: OrbitRuntimeOptions) => Promise<OrbitRuntime>
  onError?: (error: unknown) => void
}

export type VercelFetchHandler = {
  fetch: (request: Request) => Promise<Response>
  close: () => Promise<void>
}

const RECOVERY_HEADERS = [
  'x-vercel-original-pathname',
  'x-vercel-original-path',
  'x-matched-path',
  'x-invoke-path',
  'x-forwarded-uri',
  'x-original-url',
  'x-vercel-proxied-path',
] as const

const INTERNAL_QUERY_PARAM = '__orbit_path'

const isAllowedRecoveredPath = (pathname: string) =>
  pathname.startsWith('/api/') ||
  pathname.startsWith('/orbit/api/') ||
  pathname === '/mcp'

const isFunctionPath = (pathname: string) =>
  pathname === '/api' ||
  pathname === '/api/' ||
  pathname === '/api/index' ||
  pathname === '/api/index.js'

const normalizeHeaderPath = (value: string | null): string | null => {
  const trimmed = value?.split(',')[0]?.trim()
  if (!trimmed) return null
  let candidate = trimmed
  if (/^https?:\/\//i.test(candidate)) {
    try {
      candidate = new URL(candidate).pathname
    } catch {
      return null
    }
  }
  candidate = candidate.split('?')[0] ?? ''
  if (!candidate.startsWith('/')) candidate = `/${candidate}`
  if (candidate.startsWith('//')) return null
  return candidate
}

const recoverPathname = (request: Request, url: URL): string | null => {
  const queryPath = url.searchParams.get(INTERNAL_QUERY_PARAM)
  if (queryPath && isAllowedRecoveredPath(queryPath)) return queryPath
  if (!isFunctionPath(url.pathname)) return null
  for (const header of RECOVERY_HEADERS) {
    const candidate = normalizeHeaderPath(request.headers.get(header))
    if (candidate && isAllowedRecoveredPath(candidate)) return candidate
  }
  return null
}

/**
 * Vercel rewrites can hand the function its destination path (`/api/index`)
 * while preserving rewrite query parameters or original-path headers depending
 * on the routing mode. Rebuild a clean request URL for the shared Hono app.
 */
export function restoreVercelRequest(request: Request): Request {
  const url = new URL(request.url)
  const originalPath = recoverPathname(request, url)
  const hadInternalParam = url.searchParams.has(INTERNAL_QUERY_PARAM)
  if (hadInternalParam) url.searchParams.delete(INTERNAL_QUERY_PARAM)
  if (originalPath) url.pathname = originalPath
  if (url.href === request.url) return request
  return new Request(url, request as unknown as RequestInit)
}

const jsonError = (message: string, status = 500) =>
  new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })

/**
 * Build the single Vercel Node function entrypoint. The runtime (and its
 * libSQL/Turso clients) is initialized lazily once per warm instance; failed
 * initialization is not cached so a corrected database/env can recover.
 */
export function createVercelHandler(options: VercelHandlerOptions = {}): VercelFetchHandler {
  const env = options.env ?? process.env
  const factory = options.createRuntime ?? createOrbitRuntime
  const onError = options.onError ?? ((error: unknown) => {
    console.error('[trajan-orbit] request failed:', error)
  })

  let runtimePromise: Promise<OrbitRuntime> | null = null

  const getRuntime = (): Promise<OrbitRuntime> => {
    if (!runtimePromise) {
      runtimePromise = Promise.resolve()
        .then(() => factory({ env, servePages: false }))
        .catch((error) => {
          runtimePromise = null
          throw error
        })
    }
    return runtimePromise
  }

  return {
    async fetch(request: Request): Promise<Response> {
      try {
        const runtime = await getRuntime()
        return await runtime.fetch(restoreVercelRequest(request))
      } catch (error) {
        onError(error)
        const message = error instanceof Error ? error.message : 'Internal server error'
        return jsonError(message)
      }
    },

    async close(): Promise<void> {
      const pending = runtimePromise
      runtimePromise = null
      if (!pending) return
      try {
        const runtime = await pending
        runtime.close()
      } catch {
        // Initialization failed; nothing to close.
      }
    },
  }
}
