import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../src/styles.css';
import { Toasts } from '../src/components/ui';
import { setSnapshot, setDevice } from '../src/offline/store';
import { catalogue } from './data';
import { useQtyLines } from '../src/pages/Stores';
import { StockPicker } from '../src/components/StockPicker';
import Till from '../src/pages/Till';
import Inventory, { QtyCell } from '../src/pages/Inventory';

const sp = new URLSearchParams(location.search), n = Number(sp.get('n') ?? 6000), view = sp.get('view') ?? 'till';
const products = catalogue(n);
const settings = { rate: 2800, book_rate: 2800, vat: 16, tz: 'Africa/Kinshasa', company: { name: 'Bench' }, features: { customer_optional: true, barcode: true, till_sells: true } };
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

function Picker() {
  const qty = useQtyLines();
  (window as unknown as { __setLine: unknown }).__setLine = qty.setLine;
  return <StockPicker all={products} qty={qty} codes cols={[{ th: 'In store', td: (p) => <QtyCell p={p} q={p.wh_qty} /> }]} qtyHead="Quantity" aria={(p) => `Quantity ${p.name}`} sideTitle="To add" />;
}

async function go() {
  if (view === 'till') {
    await setSnapshot({ shop, settings: settings as never, products, stock, at: Date.now(), categories: [], ranks, pv: 'x', full_at: Date.now() });
    await setDevice({ id: 'd1', code: 'T1', shop_id: 'shop1', shop_code: 'SMG', last_seq: 0 });
  }
  const el = view === 'till' ? <Till /> : view === 'picker' ? <Picker /> : <Inventory />;
  createRoot(document.getElementById('r')!).render(<QueryClientProvider client={qc}><MemoryRouter><Toasts>{el}</Toasts></MemoryRouter></QueryClientProvider>);
  (window as unknown as { __products: unknown }).__products = products;
}
void go();
