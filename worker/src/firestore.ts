/**
 * Just enough of Firestore's REST API for the notification worker.
 *
 * The Firebase SDK is far heavier than a Cloudflare Worker's CPU allowance
 * wants, and this needs four things: read a document, write some fields of it,
 * delete some fields of it, and do so only if nobody changed it meanwhile.
 * The database rules are open, so the web API key is all the access needed.
 */
const PROJECT = 'stocks-b13c5';
const API_KEY = 'AIzaSyBQzn4hcka-PM4Ns7OO22p7OgvQ4iQ4do8';
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

/** Where a set of reads and writes goes: one Firebase project. */
export interface Project {
  base: string;
  key: string;
}
const FANTASY: Project = { base: BASE, key: API_KEY };

/** Any other Firebase project with open rules, reached the same way. */
export function project(id: string, key: string): Project {
  return { base: `https://firestore.googleapis.com/v1/projects/${id}/databases/(default)/documents`, key };
}

type Plain = null | boolean | number | string | Plain[] | { [key: string]: Plain };
type Value = Record<string, unknown>;

/* ------------------------------------------------------------- the codec -- */

function decode(value: Value): Plain {
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue as boolean;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('stringValue' in value) return value.stringValue as string;
  if ('timestampValue' in value) return value.timestampValue as string;
  if ('arrayValue' in value) {
    return (((value.arrayValue as { values?: Value[] }).values ?? []) as Value[]).map(decode);
  }
  if ('mapValue' in value) return decodeFields(((value.mapValue as { fields?: Record<string, Value> }).fields ?? {}));
  return null;
}

export function decodeFields(fields: Record<string, Value>): Record<string, Plain> {
  const out: Record<string, Plain> = {};
  for (const [key, value] of Object.entries(fields)) out[key] = decode(value);
  return out;
}

function encode(value: unknown): Value {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (typeof value === 'string') return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  const fields: Record<string, Value> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (inner !== undefined) fields[key] = encode(inner);
  }
  return { mapValue: { fields } };
}

/** Field-path segments that are not plain identifiers must be back-quoted. */
function quote(segment: string): string {
  return /^[A-Za-z_][A-Za-z_0-9]*$/.test(segment) ? segment : '`' + segment.replace(/[`\\]/g, (c) => '\\' + c) + '`';
}

/* ------------------------------------------------------------- reading -- */

export interface Snapshot {
  data: Record<string, Plain>;
  /** Absent when the document does not exist yet. */
  updateTime?: string;
}

export async function getDoc(path: string, at: Project = FANTASY): Promise<Snapshot> {
  const response = await fetch(`${at.base}/${path}?key=${at.key}`);
  if (response.status === 404) return { data: {} };
  if (!response.ok) throw new Error(`firestore get ${path}: ${response.status}`);
  const body = (await response.json()) as { fields?: Record<string, Value>; updateTime?: string };
  return { data: decodeFields(body.fields ?? {}), updateTime: body.updateTime };
}

/* ------------------------------------------------------------- writing -- */

export const DELETE = Symbol('delete');
/** A change: the path into the document, and the value — or DELETE. */
export type Change = [string[], unknown];

export class PreconditionFailed extends Error {}

/**
 * Write some fields of a document, leaving the rest alone. With `ifUpdateTime`
 * the write only happens if the document is unchanged since it was read —
 * which is how a message is claimed by exactly one sender.
 */
export async function patchDoc(path: string, changes: Change[], ifUpdateTime?: string, at: Project = FANTASY): Promise<void> {
  if (changes.length === 0) return;
  const document: Record<string, unknown> = {};
  const mask: string[] = [];
  for (const [segments, value] of changes) {
    mask.push(segments.map(quote).join('.'));
    if (value === DELETE) continue; // in the mask, absent from the body: deleted
    let node = document;
    segments.forEach((segment, index) => {
      if (index === segments.length - 1) node[segment] = value;
      else node = (node[segment] = (node[segment] as Record<string, unknown>) ?? {}) as Record<string, unknown>;
    });
  }
  const params = new URLSearchParams({ key: at.key });
  for (const field of mask) params.append('updateMask.fieldPaths', field);
  if (ifUpdateTime) params.set('currentDocument.updateTime', ifUpdateTime);
  const response = await fetch(`${at.base}/${path}?${params}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: (encode(document).mapValue as { fields: Record<string, Value> }).fields }),
  });
  if (response.ok) return;
  const text = await response.text();
  if (ifUpdateTime && (response.status === 409 || /FAILED_PRECONDITION|ABORTED/.test(text))) {
    throw new PreconditionFailed(text);
  }
  throw new Error(`firestore patch ${path}: ${response.status} ${text.slice(0, 200)}`);
}

/* ------------------------------------------------------------- queries -- */

/** Documents whose string field lies in [from, to], with their paths. */
export async function queryRange(
  collection: string,
  field: string,
  from: string,
  to: string,
): Promise<{ id: string; data: Record<string, Plain>; updateTime: string }[]> {
  const response = await fetch(`${BASE}:runQuery?key=${API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collection }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: field }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: from } } },
              { fieldFilter: { field: { fieldPath: field }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: to } } },
            ],
          },
        },
        limit: 50,
      },
    }),
  });
  if (!response.ok) throw new Error(`firestore query ${collection}: ${response.status}`);
  const rows = (await response.json()) as { document?: { name: string; fields?: Record<string, Value>; updateTime: string } }[];
  return rows
    .filter((row) => row.document)
    .map((row) => ({
      id: row.document!.name.split('/').pop()!,
      data: decodeFields(row.document!.fields ?? {}),
      updateTime: row.document!.updateTime,
    }));
}

/** Every document in a (sub)collection, by id. */
export async function listDocs(path: string): Promise<{ id: string; data: Record<string, Plain> }[]> {
  const out: { id: string; data: Record<string, Plain> }[] = [];
  let token = '';
  for (let page = 0; page < 10; page += 1) {
    const params = new URLSearchParams({ key: API_KEY, pageSize: '300' });
    if (token) params.set('pageToken', token);
    const response = await fetch(`${BASE}/${path}?${params}`);
    if (!response.ok) throw new Error(`firestore list ${path}: ${response.status}`);
    const body = (await response.json()) as {
      documents?: { name: string; fields?: Record<string, Value> }[];
      nextPageToken?: string;
    };
    for (const document of body.documents ?? []) {
      out.push({ id: document.name.split('/').pop()!, data: decodeFields(document.fields ?? {}) });
    }
    if (!body.nextPageToken) break;
    token = body.nextPageToken;
  }
  return out;
}
