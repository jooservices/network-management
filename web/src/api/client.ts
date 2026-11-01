// Hand-written stand-in until the generated API client replaces this module.

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export type ProblemDetails = {
  type?: string
  title?: string
  status?: number
  detail?: string
  code?: string
  errors?: FieldProblem[]
  vaultLocked?: boolean
  profileName?: string
}

export type FieldProblem = { field: string; code: string; message: string }

export class ApiError extends Error {
  readonly type: string | undefined
  readonly title: string | undefined
  readonly status: number
  readonly detail: string | undefined
  readonly code: string | undefined
  readonly errors: FieldProblem[]
  readonly requestId: string | undefined
  readonly retryAfter: string | undefined
  readonly vaultLocked: boolean
  readonly profileName: string | undefined

  constructor(status: number, problem: ProblemDetails, requestId?: string, retryAfter?: string) {
    super(problem.detail ?? problem.title ?? `Request failed with status ${status}`)
    this.name = 'ApiError'
    this.type = problem.type
    this.title = problem.title
    this.status = problem.status ?? status
    this.detail = problem.detail
    this.code = problem.code
    this.errors = problem.errors ?? []
    this.vaultLocked = problem.vaultLocked === true
    this.profileName = problem.profileName
    this.requestId = requestId
    this.retryAfter = retryAfter
    this.vaultLocked = problem.vaultLocked === true
    this.profileName = problem.profileName
  }
}

export type ApiClientDependencies = {
  fetchFn?: typeof fetch
  readCookie?: (name: string) => string | null
}

function readBrowserCookie(name: string): string | null {
  if (typeof document === 'undefined') {
    return null
  }

  const prefix = `${name}=`
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim()
    if (!trimmed.startsWith(prefix)) {
      continue
    }

    const raw = trimmed.slice(prefix.length)
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }

  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function readProblem(value: unknown): ProblemDetails {
  if (!isRecord(value)) {
    return {}
  }

  const problem: ProblemDetails = {}
  const type = readString(value.type)
  const title = readString(value.title)
  const detail = readString(value.detail)
  const code = readString(value.code)
  const profileName = readString(value.profileName) ?? readString(value.profile_name)
  if (type !== undefined) {
    problem.type = type
  }
  if (title !== undefined) {
    problem.title = title
  }
  if (typeof value.status === 'number') {
    problem.status = value.status
  }
  if (detail !== undefined) {
    problem.detail = detail
  }
  if (code !== undefined) {
    problem.code = code
  }
  if (value.vaultLocked === true || value.vault_locked === true) {
    problem.vaultLocked = true
  }
  if (profileName !== undefined) {
    problem.profileName = profileName
  }
  if (Array.isArray(value.errors)) {
    problem.errors = value.errors.filter(isRecord).map((item) => ({
      field: readString(item.field) ?? '',
      code: readString(item.code) ?? '',
      message: readString(item.message) ?? '',
    }))
  }
  return problem
}

async function readProblemFromResponse(response: Response): Promise<ProblemDetails> {
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('json')) {
    return {}
  }

  try {
    return readProblem(await response.json())
  } catch {
    return {}
  }
}

export function createApiClient(dependencies: ApiClientDependencies = {}) {
  const fetchFn: typeof fetch =
    dependencies.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const readCookie = dependencies.readCookie ?? readBrowserCookie

  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/json')
    }
    if (MUTATING_METHODS.has(method)) {
      const token = readCookie('nm_csrf')
      if (token) {
        headers.set('X-CSRF-Token', token)
      }
    }

    const response = await fetchFn(path, {
      ...init,
      method,
      headers,
      credentials: 'include',
    })

    if (!response.ok) {
      const requestId = response.headers.get('X-Request-ID')?.trim()
      throw new ApiError(
        response.status,
        await readProblemFromResponse(response),
        requestId ? requestId : undefined,
        response.headers.get('Retry-After') ?? undefined,
      )
    }

    return response
  }

  async function readJson<T>(response: Response): Promise<T> {
    if (response.status === 204) {
      return undefined as T
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('json')) {
      return undefined as T
    }

    return (await response.json()) as T
  }

  return {
    async request<T>(path: string, init: RequestInit = {}): Promise<T> {
      return readJson<T>(await send(path, init))
    },
    async requestWithMetadata<T>(
      path: string,
      init: RequestInit = {},
    ): Promise<{ data: T; headers: Headers }> {
      const response = await send(path, init)
      return { data: await readJson<T>(response), headers: response.headers }
    },
    async requestBlob(
      path: string,
      init: RequestInit = {},
    ): Promise<{ data: Blob; headers: Headers }> {
      const response = await send(path, init)
      return { data: await response.blob(), headers: response.headers }
    },
  }
}

export type ApiClient = ReturnType<typeof createApiClient>

export const api = createApiClient()
