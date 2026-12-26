// Cliente HTTP central da VisionAI. O token fica no navegador e é enviado via Bearer;
// saldos, créditos e permissões são sempre decididos pelo servidor.

const TOKEN_KEY = 'visionai_token';

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY) || '',
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: any;
  constructor(status: number, message: string, code?: string, details?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

type Options = { method?: string; body?: any; auth?: boolean; signal?: AbortSignal; raw?: boolean };

export async function api<T = any>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = tokenStore.get();
  if (token && opts.auth !== false) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    if (opts.body instanceof FormData) {
      body = opts.body;
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method: opts.method || 'GET', headers, body, signal: opts.signal });
  } catch {
    throw new ApiError(0, 'Falha de conexão com o servidor. Verifique sua internet e tente novamente.', 'network_error');
  }
  if (res.status === 401 && opts.auth !== false) {
    if (onUnauthorized) onUnauthorized();
  }
  let data: any = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else if (opts.raw) {
    data = res;
  } else {
    data = await res.text().catch(() => '');
  }
  if (!res.ok) {
    const msg = (data && typeof data === 'object' && data.error) || `Erro ${res.status} ao processar a requisição.`;
    throw new ApiError(res.status, msg, data?.code, data?.details);
  }
  return data as T;
}

/** Upload multipart com progresso real (XHR). */
export function uploadWithProgress(
  file: File,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<{ asset: any }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const fd = new FormData();
    fd.append('file', file, file.name);
    xhr.open('POST', '/api/uploads');
    const token = tokenStore.get();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new ApiError(0, 'Falha de conexão durante o upload.', 'network_error'));
    xhr.ontimeout = () => reject(new ApiError(0, 'Tempo esgotado no upload.', 'timeout'));
    xhr.onload = () => {
      let data: any = null;
      try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data?.error || `Falha no upload (${xhr.status}).`, data?.code, data?.details));
    };
    if (signal) {
      signal.addEventListener('abort', () => xhr.abort());
    }
    xhr.send(fd);
  });
}
