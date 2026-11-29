// A fake catalogue the size of a supermarket's: n items with barcodes, in 40 categories
import type { Product } from '../src/lib/types';
const words = ['Lait', 'Biscuit', 'Savon', 'Huile', 'Riz', 'Sucre', 'Jus', 'Eau', 'Chocolat', 'Shampoo', 'Lotion', 'Cahier', 'Bougie', 'Cafe', 'The', 'Sel', 'Farine', 'Pate', 'Sardine', 'Tomate'];
export function catalogue(n: number): Product[] {
  const out: Product[] = [];
  for (let i = 0; i < n; i++) {
    const per = [1, 6, 12, 24, 48, 150][i % 6];
    out.push({ id: 'p' + i, sku: 'SK' + (100000 + i), name: `${words[i % 20]} ${['Africa', 'Gold', 'Super', 'Royal', 'Mini'][i % 5]} ${100 + (i % 900)}g #${i}`, category: 'Cat ' + (i % 40), stock_unit: 'pcs', is_bundle: false,
      per_carton: per, pieces_per_set: 0, price_usd: 0.5 + (i % 50) / 10, half_dozen_usd: 0, dozen_usd: per === 12 ? 0 : 5 + (i % 30), carton_usd: per > 1 ? per * (0.6 + (i % 50) / 10) : 0, piece_usd: 0,
      reorder: per, wh_qty: 100 + (i % 500), active: true, barcode: null, barcodes: [String(6000000000000 + i * 7)] });
  }
  return out;
}
export const codeOf = (i: number) => String(6000000000000 + i * 7);
