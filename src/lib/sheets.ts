import type { Registration } from './expiry';

export interface ApplyResult {
  upserts: number;
  deletes: number;
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

async function callScript<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  let response: Response;
  try {
    // text/plain avoids a CORS preflight; Apps Script parses e.postData.contents as JSON.
    response = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not reach Apps Script. Check the URL, deployment access and your connection. (${detail})`);
  }

  if (!response.ok) {
    throw new Error(`Apps Script returned HTTP ${response.status}.`);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(
      'Apps Script did not return JSON. Make sure the Web App is deployed with "Who has access: Anyone".',
    );
  }

  if (!data || typeof data !== 'object' || (data as { ok?: unknown }).ok !== true) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error?: unknown }).error ?? 'Unknown Apps Script error')
        : 'Apps Script rejected the request.';
    throw new Error(message);
  }

  return data as T;
}

export async function listRemote(url: string, token: string): Promise<unknown[]> {
  const data = await callScript<{ records?: unknown }>(url, { action: 'list', token });
  return Array.isArray(data.records) ? data.records : [];
}

export async function applyRemote(
  url: string,
  token: string,
  upserts: Registration[],
  deletes: string[],
): Promise<ApplyResult> {
  const data = await callScript<{ upserts?: unknown; deletes?: unknown }>(url, {
    action: 'sync',
    token,
    upserts,
    deletes,
  });
  return {
    upserts: Number(data.upserts) || 0,
    deletes: Number(data.deletes) || 0,
  };
}
