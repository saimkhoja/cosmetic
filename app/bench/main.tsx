import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../src/styles.css';
import { Toasts } from '../src/components/ui';
import { setSnapshot, setDevice } from '../src/offline/store';
import { catalogue } from './data';
import { useQtyLines } from '../src/pages/Stores';
import { StockPicker, blankLine, entryItem, entryPcs, type Line } from '../src/components/StockPicker';
import { useMemo, useState } from 'react';
import type { Product } from '../src/lib/types';
import Till from '../src/pages/Till';
import Inventory, { QtyCell } from '../src/pages/Inventory';
import Reports from '../src/pages/Reports';
import Vendeurs from '../src/pages/Vendeurs';

const sp = new URLSearchParams(location.search), n = Number(sp.get('n') ?? 6000), view = sp.get('view') ?? 'till';
const products = catalogue(n);
const settings = { rate: 2800, book_rate: 2800, vat: 16, tz: 'Africa/Kinshasa', company: { name: 'Bench' }, features: { customer_optional: true, barcode: true, till_sells: true, vendeurs: true, stock_only: sp.get('only') === '1' } };
const shop = { id: 'shop1', code: 'SMG', name: 'Super mart', address: '', active: true };
const stock: Record<string, { qty: number; open_pieces: number }> = {};
products.forEach((p, i) => { stock[p.id] = { qty: i % 300, open_pieces: 0 }; });
const ranks = products.slice(0, 2000).map((p, i) => ({ product_id: p.id, sold_30: (2000 - i) * 3, in_season: true }));
const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, refetchOnWindowFocus: false } } });
qc.setQueryData(['products'], products);
qc.setQueryData(['settings'], settings);
qc.setQueryData(['costs'], products.map((p) => ({ product_id: p.id, carton_cost_usd: p.price_usd * p.per_carton * 0.8, cost_usd: p.price_usd * 0.8 })));
qc.setQueryData(['categories'], Array.from({ length: 40 }, (_, i) => ({ id: 'c' + i, name: 'Cat ' + i, seasonal: false, season_months: [] })));
qc.setQueryData(['shops'], [shop]);
qc.setQueryData(['stock', 'all'], products.map((p) => ({ shop_id: 'shop1', product_id: p.id, qty: stock[p.id].qty, open_pieces: 0 })));
qc.setQueryData(['suppliers'], []);
qc.setQueryData(['ranks', 'all'], ranks);

// Add stock to shops keeps an item's repeat scans as entries of their own ("<id>#<n>"), as in Deliveries.tsx StockInModal
function usePickLines() {
  const [lines, setLines] = useState<Record<string, Line>>({});
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), []);
  const qtyBy = useMemo(() => { const m = new Map<string, number>(); for (const [k, l] of Object.entries(lines)) { const id = entryItem(k), p = byId.get(id); if (p) m.set(id, (m.get(id) ?? 0) + entryPcs(p, l)); } return m; }, [lines, byId]);
  const setLine = (p: Product, patch: Partial<Line>, key = p.id) => setLines((x) => ({ ...x, [key]: { ...(x[key] ?? blankLine(p)), ...patch } }));
  return { lines, setLine, pcsOf: (p: Product) => qtyBy.get(p.id) ?? 0 };
}
function Picker() {
  const keyed = usePickLines(), plain = useQtyLines(), qty = sp.get('repeat') === '1' ? keyed : plain;
  (window as unknown as { __setLine: unknown }).__setLine = qty.setLine;
  return <StockPicker all={products} qty={qty} codes repeat={sp.get('repeat') === '1'} cols={[{ th: 'In store', td: (p) => <QtyCell p={p} q={p.wh_qty} /> }]} qtyHead="Quantity" aria={(p) => `Quantity ${p.name}`} sideTitle="To add" />;
}

async function go() {
  if (view === 'till') {
    await setSnapshot({ shop, settings: settings as never, products, stock, at: Date.now(), categories: [], ranks, pv: 'x', full_at: Date.now() });
    await setDevice({ id: 'd1', code: 'T1', shop_id: 'shop1', shop_code: 'SMG', last_seq: 0 });
  }
  const el = view === 'till' ? <Till /> : view === 'picker' ? <Picker /> : view === 'reports' ? <Reports /> : view === 'vendeurs' ? <Vendeurs /> : <Inventory />;
  createRoot(document.getElementById('r')!).render(<QueryClientProvider client={qc}><MemoryRouter><Toasts>{el}</Toasts></MemoryRouter></QueryClientProvider>);
  (window as unknown as { __products: unknown }).__products = products;
}
void go();
