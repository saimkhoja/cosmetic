// QS Intelligence's look-ups in a shop's own data: the tools the AI calls to answer "how many times did X come in this
// month", "what sells most", "why is bill 123 this total". READ-ONLY by construction: every look-up is a GET to the
// client's PostgREST with the person's OWN login, so the client database's row level security gives them exactly
// what QuickSales shows them (a Shop Admin: their shop, the sales up to the limit; the Admin: everything). A GET can
// read a table or run a report function marked stable (PostgREST refuses a GET to anything that writes).
// On top of that, a Shop Admin is never shown costs or profit (the app does not show them either).

import { REPORTS, TABLES } from './schema.ts';

export type Role = 'admin' | 'shopadmin';
export interface Reader { url: string; key: string; token: string }

/** Never read: passcode hashes, internal counters, the tills' live state. */
const NEVER = new Set(['shop_passcodes', 'catalog_version', 'store_seq', 'vendeur_seq', 'voucher_seq', 'open_sales']);
/** What a Shop Admin may look up: their shop's side of QuickSales (row level security narrows each to their shop). */
const SHOPADMIN_TABLES = new Set([
  'categories', 'products', 'shop_stock', 'shops', 'settings', 'profiles',
  'invoices', 'invoice_items', 'invoice_edits', 'sale_orders', 'discount_grants',
  'stock_arrivals', 'stock_arrival_items', 'deliveries', 'delivery_items', 'delivery_edits', 'stock_requests', 'stock_request_items',
  'shop_returns', 'return_items', 'money_exchanges',
  'vendeurs', 'vendeur_payments', 'vendeur_promos', 'vendeur_promo_items', 'promo_reports',
  'loyalty_cards', 'loyalty_moves', 'loyalty_ranges',
]);
// (not item_sales, stock_report or vendeur_collections: QuickSales keeps them for the Admin; not item_ranks: it counts
// every sale of the shop, also those above the Shop Admin's sales limit)
const SHOPADMIN_REPORTS = new Set([
  'item_insights', 'sales_report', 'invoice_totals', 'exchange_list', 'open_sales_list',
  'vendeur_list', 'vendeur_statement', 'promo_report', 'promo_report_range',
  'loyalty_card', 'loyalty_cards', 'loyalty_ranges', 'shop_tills', 'shop_operators',
]);
/** Reports that are not about the business (they serve the app's own screens). */
const NOT_REPORTS = new Set(['setup_needed', 'open_sales_mine']);
/** Keys a Shop Admin never sees, at any depth of an answer. */
const HIDDEN_FROM_SHOPADMIN = /cost|profit|margin|cogs/i;

export function tablesFor(role: Role): string[] {
  return Object.keys(TABLES).filter((t) => !NEVER.has(t) && (role === 'admin' || SHOPADMIN_TABLES.has(t))).sort();
}
export function reportsFor(role: Role): string[] {
  return Object.keys(REPORTS).filter((r) => !NOT_REPORTS.has(r) && (role === 'admin' || SHOPADMIN_REPORTS.has(r))).sort();
}

/** What the AI is told about the data it can look up, for this person. */
export function dataMap(role: Role): string {
  const hide = (s: string) => role === 'admin' ? s : s.split(', ').filter((c) => !HIDDEN_FROM_SHOPADMIN.test(c.split(' ')[0])).join(', ');
  return [
    'TABLES (column type):',
    ...tablesFor(role).map((t) => `${t}: ${hide(TABLES[t])}`),
    '',
    'REPORTS (arguments):',
    ...reportsFor(role).map((r) => `${r}(${REPORTS[r]})`),
  ].join('\n');
}

const OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'in', 'is'] as const;

/** The tools as the AI is offered them (OpenAI function calling, strict). */
export function toolsFor(role: Role) {
  return [
    {
      type: 'function',
      function: {
        name: 'read_table',
        description: 'Read rows of one table of the shop\'s QuickSales data (PostgREST). Use select to pick columns and to embed related rows, e.g. "no,t,total,items:invoice_items(name,qty,price,line)". Times are UTC timestamps: filter with the shop\'s offset, e.g. t gte 2026-12-01T00:00:00+01:00.',
        strict: true,
        parameters: {
          type: 'object', additionalProperties: false, required: ['table', 'select', 'filters', 'order', 'limit'],
          properties: {
            table: { type: 'string', enum: tablesFor(role) },
            select: { type: 'string', description: 'Columns, comma separated, "*" for all; embedded tables as name:table(columns)' },
            filters: {
              type: 'array', description: 'All must hold. For op "in" the value is (a,b,c); for "is" null, true or false; like/ilike use * as the wildcard',
              items: {
                type: 'object', additionalProperties: false, required: ['column', 'op', 'value'],
                properties: { column: { type: 'string' }, op: { type: 'string', enum: [...OPS] }, value: { type: 'string' } },
              },
            },
            order: { type: ['string', 'null'], description: 'e.g. "t.desc" or "name.asc,qty.desc"; null for none' },
            limit: { type: ['integer', 'null'], description: 'Rows, at most 1000 (default 200)' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'run_report',
        description: 'Run one of QuickSales\' own reports, the same figures its screens show. Dates are YYYY-MM-DD in the shop\'s time zone. Leave out an argument that has a DEFAULT to use it.',
        strict: true,
        parameters: {
          type: 'object', additionalProperties: false, required: ['report', 'args'],
          properties: {
            report: { type: 'string', enum: reportsFor(role) },
            args: {
              type: 'array',
              items: { type: 'object', additionalProperties: false, required: ['name', 'value'], properties: { name: { type: 'string' }, value: { type: 'string' } } },
            },
          },
        },
      },
    },
  ];
}

export class LoginGone extends Error {}

const RESULT_MAX = 40_000;
/** item_insights lists every item that sold, came in or is in stock: room for a few hundred items. */
const RESULT_MAX_OF: Record<string, number> = { item_insights: 150_000 };

/** Takes out what a Shop Admin may not see, at any depth. */
export function hideFor(role: Role, v: unknown): unknown {
  if (role === 'admin' || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => hideFor(role, x));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !HIDDEN_FROM_SHOPADMIN.test(k)).map(([k, x]) => [k, hideFor(role, x)]));
}

/** The PostgREST path of a tool call, or the reason it is refused (said back to the AI, which can try again). */
export function pathOf(role: Role, name: string, a: Record<string, unknown>): { path: string; limit?: number } | { error: string } {
  const enc = encodeURIComponent;
  if (name === 'read_table') {
    const table = String(a.table ?? '');
    if (!tablesFor(role).includes(table)) return { error: `No table "${table}" to read` };
    const select = String(a.select ?? '*').replace(/\s+/g, '') || '*';
    if (!/^[A-Za-z0-9_,:*()!.\-]{1,400}$/.test(select)) return { error: 'select: only column and table names, commas, : ( ) * ! . -' };
    if (role !== 'admin' && HIDDEN_FROM_SHOPADMIN.test(select)) return { error: 'Costs and profit are shown to the Admin only' };
    const parts = [`select=${enc(select)}`];
    for (const f of Array.isArray(a.filters) ? a.filters as Record<string, unknown>[] : []) {
      const col = String(f?.column ?? ''), op = String(f?.op ?? ''), val = String(f?.value ?? '');
      if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(col)) return { error: `Bad column "${col}"` };
      if (!(OPS as readonly string[]).includes(op)) return { error: `Bad op "${op}"` };
      if (role !== 'admin' && HIDDEN_FROM_SHOPADMIN.test(col)) return { error: 'Costs and profit are shown to the Admin only' };
      if (['select', 'order', 'limit', 'offset', 'or', 'and', 'on_conflict', 'columns'].includes(col)) return { error: `Bad column "${col}"` };
      parts.push(`${col}=${op}.${enc(val)}`);
    }
    if (a.order != null && String(a.order).trim()) {
      const order = String(a.order).replace(/\s+/g, '');
      if (!/^[a-z0-9_.,]{1,200}$/.test(order)) return { error: 'order: e.g. t.desc or name.asc' };
      parts.push(`order=${enc(order)}`);
    }
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(a.limit ?? 200)) || 200));
    parts.push(`limit=${limit}`);
    return { path: `/rest/v1/${table}?${parts.join('&')}`, limit };
  }
  if (name === 'run_report') {
    const report = String(a.report ?? '');
    if (!reportsFor(role).includes(report)) return { error: `No report "${report}"` };
    const known = [...REPORTS[report].matchAll(/\b(p_[a-z0-9_]+)\b/g)].map((m) => m[1]);
    const parts: string[] = [];
    for (const x of Array.isArray(a.args) ? a.args as Record<string, unknown>[] : []) {
      const n = String(x?.name ?? ''), v = String(x?.value ?? '');
      if (!known.includes(n)) return { error: `${report} takes ${known.join(', ') || 'no arguments'}, not "${n}"` };
      if (v === '' || v.toLowerCase() === 'null') continue;
      parts.push(`${n}=${enc(v)}`);
    }
    return { path: `/rest/v1/rpc/${report}${parts.length ? '?' + parts.join('&') : ''}` };
  }
  return { error: `No tool "${name}"` };
}

/** Runs one tool call: what the AI reads back, as text. Only ever a GET with the person's own login. */
export async function lookUp(r: Reader, role: Role, name: string, args: Record<string, unknown>): Promise<string> {
  const p = pathOf(role, name, args);
  if ('error' in p) return JSON.stringify({ error: p.error });
  const res = await fetch(`${r.url}${p.path}`, { method: 'GET', headers: { apikey: r.key, Authorization: `Bearer ${r.token}`, Accept: 'application/json' } });
  if (res.status === 401) throw new LoginGone();
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try { const e = JSON.parse(text); msg = [e.message, e.hint, e.details].filter(Boolean).join(' ') || msg; } catch { /* as it came */ }
    return JSON.stringify({ error: res.status === 403 ? 'Not open to this person in QuickSales' : msg });
  }
  let data: unknown;
  try { data = hideFor(role, JSON.parse(text)); } catch { return JSON.stringify({ error: 'unreadable answer' }); }
  const rows = Array.isArray(data) ? data.length : null;
  let out = JSON.stringify(rows === null ? { result: data } : { rows, more_may_exist: rows === p.limit, data });
  const max = RESULT_MAX_OF[String(args.report ?? '')] ?? RESULT_MAX;
  if (out.length > max) out = out.slice(0, max) + ' …[cut: too long; ask for fewer columns or rows, narrow the report (e.g. p_find), or use another report]';
  return out;
}
