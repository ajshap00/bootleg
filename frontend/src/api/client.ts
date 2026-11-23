import { reportServer } from './connectivity';
import type { ApiError as ApiErrorBody } from './types';

/** Thrown for every non-2xx response. `error` is the machine code from the API. */
export class ApiError extends Error {
  readonly status: number;
  readonly error: string;

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiError';
    this.status = status;
    this.error = body.error;
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

type Query = Record<string, string | number | boolean | null | undefined>;

interface RequestOptions {
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

/** Endpoints whose 401 is an expected answer, not a signal to leave the page. */
const NO_REDIRECT_ON_401 = ['/api/auth/me', '/api/auth/login'];

let onUnauthorized: () => void = () => {
  if (window.location.pathname !== '/login') window.location.assign('/login');
};

/** The router registers an SPA navigation here so a 401 does not reload the page. */
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

function buildUrl(path: string, query?: Query): string {
  const base = path.startsWith('/api') ? path : `/api${path.startsWith('/') ? '' : '/'}${path}`;
  if (!query) return base;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== null && value !== undefined) params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

async function parseError(res: Response): Promise<ApiErrorBody> {
  try {
    const data: unknown = await res.json();
    if (data && typeof data === 'object') {
      const d = data as Partial<ApiErrorBody> & { detail?: unknown };
      if (typeof d.error === 'string' && typeof d.message === 'string') {
        return { error: d.error, message: d.message };
      }
      if (typeof d.detail === 'string') return { error: 'error', message: d.detail };
    }
  } catch {
    /* body was not JSON */
  }
  return { error: 'http_error', message: res.statusText || `Request failed (${res.status})` };
}

async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const url = buildUrl(path, opts.query);
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: BodyInit | undefined;

  if (opts.body instanceof FormData) {
    body = opts.body; // the browser sets the multipart boundary
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  let res: Response;
  try {
    res = await fetch(url, { method, headers, body, signal: opts.signal, credentials: 'same-origin' });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    reportServer(false);
    throw new ApiError(0, { error: 'network', message: 'Cannot reach the server. Check your connection.' });
  }

  // The service worker marks answers it served from cache because the server was unreachable;
  // a proxy (Tailscale serve) answers 502-504 without our JSON body when the server is off.
  const proxyDown = res.status >= 502 && res.status <= 504 && !res.headers.get('Content-Type')?.includes('json');
  reportServer(res.headers.get('X-Bootleg-Offline') !== '1' && !proxyDown);

  if (!res.ok) {
    const err = new ApiError(res.status, await parseError(res));
    if (res.status === 401 && !NO_REDIRECT_ON_401.some((p) => url.startsWith(p))) onUnauthorized();
    throw err;
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const api = {
  get: <T>(path: string, opts?: Omit<RequestOptions, 'body'>) => request<T>('GET', path, opts),
  post: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>) =>
    request<T>('POST', path, { ...opts, body }),
  put: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>) =>
    request<T>('PUT', path, { ...opts, body }),
  patch: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>) =>
    request<T>('PATCH', path, { ...opts, body }),
  del: <T = void>(path: string, opts?: RequestOptions) => request<T>('DELETE', path, opts),
};
