import type { Registration } from './expiry';
import type { DeletionTombstone } from './storage';

export interface ApplyResult { upserts: number; deletes: number; revision: number; }
export interface RemoteChange { revision: number; type: 'upsert' | 'delete'; id: string; record: unknown | null; changed_at: string; }
export interface RemoteSnapshot { records: unknown[]; tombstones: DeletionTombstone[]; revision: number; }
export interface RemoteChanges { changes: RemoteChange[]; revision: number; resetRequired: boolean; records: unknown[]; tombstones: DeletionTombstone[]; }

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

export async function listRemote(url: string, token: string): Promise<RemoteSnapshot> {
  const data = await callScript<{ records?: unknown; tombstones?: unknown; revision?: unknown }>(url, { action: 'list', token });
  return { records: Array.isArray(data.records) ? data.records : [], tombstones: Array.isArray(data.tombstones) ? data.tombstones as DeletionTombstone[] : [], revision: Number(data.revision) || 0 };
}

export async function listRemoteChanges(url: string, token: string, sinceRevision: number): Promise<RemoteChanges> {
  const data = await callScript<{ changes?: unknown; revision?: unknown; resetRequired?: unknown; records?: unknown; tombstones?: unknown }>(url, { action: 'changes', token, sinceRevision });
  const changes = Array.isArray(data.changes) ? data.changes as RemoteChange[] : [];
  return {
    changes,
    revision: Number(data.revision) || sinceRevision,
    resetRequired: data.resetRequired === true,
    records: Array.isArray(data.records) ? data.records : [],
    tombstones: Array.isArray(data.tombstones) ? data.tombstones as DeletionTombstone[] : [],
  };
}

export async function applyRemote(
  url: string,
  token: string,
  upserts: Registration[],
  deletes: string[],
): Promise<ApplyResult> {
  const data = await callScript<{ upserts?: unknown; deletes?: unknown; revision?: unknown }>(url, {
    action: 'sync',
    token,
    upserts,
    deletes,
  });
  return {
    upserts: Number(data.upserts) || 0,
    deletes: Number(data.deletes) || 0,
    revision: Number(data.revision) || 0,
  };
}
