import { Injectable, signal } from '@angular/core';
import { Supabase } from '../../services/supabase';

// Prices and promotions from the chains' own websites and apps, via the Edge Function
// supabase/functions/store-prices. Unofficial, so everything is shown "ohne Gewähr".
export type Chain = 'migros' | 'coop' | 'aldi' | 'denner' | 'lidl' | 'volg' | 'ottos';

export const CHAINS: { id: Chain; label: string; note: string }[] = [
  { id: 'migros', label: 'Migros', note: 'Sortiment und Aktionen' },
  { id: 'coop', label: 'Coop', note: 'Sortiment und Aktionen' },
  { id: 'aldi', label: 'Aldi', note: 'Sortiment und Aktionen' },
  { id: 'denner', label: 'Denner', note: 'nur Aktionen' },
  { id: 'lidl', label: 'Lidl', note: 'Sortiment und Prospekt' },
  { id: 'volg', label: 'Volg', note: 'Preise vom Onlineshop' },
  { id: 'ottos', label: "Otto's", note: 'Sortiment und Aktionen' },
];

export function chainLabel(chain: Chain): string {
  return CHAINS.find((c) => c.id === chain)?.label ?? chain;
}

export interface StoreProduct {
  chain: Chain;
  id: string;
  name: string;
  brand: string | null;
  size: string | null;
  price: number;
  regularPrice: number | null;
  promotion: string | null;
  validUntil: string | null;
  imageUrl: string | null;
  url: string | null;
}

export interface ChainResult {
  chain: Chain;
  products: StoreProduct[];
  error?: string;
}

export interface PriceState {
  status: 'loading' | 'done' | 'error';
  results: ChainResult[];
  // The search failed (or a store did not answer): asked again from this time on (ms)
  retryAt?: number;
}

// At most this many price searches run at once, so a long list does not flood the stores
const CONCURRENT = 2;
const PROMOTIONS_MS = 30 * 60 * 1000;
// A failed price search is tried again after this long, when the list asks for it
const RETRY_MS = 5 * 60 * 1000;

export function priceKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function formatPrice(price: number): string {
  return price.toFixed(2);
}

export interface UnitPrice {
  value: number; // CHF per unit
  unit: 'kg' | 'l';
}

const UNITS: Record<string, { unit: UnitPrice['unit']; factor: number }> = {
  g: { unit: 'kg', factor: 0.001 },
  gr: { unit: 'kg', factor: 0.001 },
  kg: { unit: 'kg', factor: 1 },
  ml: { unit: 'l', factor: 0.001 },
  cl: { unit: 'l', factor: 0.01 },
  dl: { unit: 'l', factor: 0.1 },
  l: { unit: 'l', factor: 1 },
};

// Pack counts in front of the size: "6 x", "2 x 6 x", "4 Stk à", "3 Stück à"
const COUNTS = /^(\d+)\s*(?:[x×*]|st(?:k|ück)\.?\s*(?:à|a|zu|x)?)\s*/;
const AMOUNT = /^(\d+(?:[.,]\d+)?)\s*(kg|gr|g|ml|cl|dl|l)(?![a-zäöü])/;

// Price per kg or litre from a pack size like "500 g", "1,5 l", "6 x 0.5 l" or "4 Stk à 125 g"; null if unknown
export function unitPrice(product: Pick<StoreProduct, 'price' | 'size'>): UnitPrice | null {
  let rest = product.size?.trim().toLowerCase() ?? '';
  let count = 1;
  for (let m = rest.match(COUNTS); m && !AMOUNT.test(rest); m = rest.match(COUNTS)) {
    count *= Number(m[1]);
    rest = rest.slice(m[0].length);
  }
  const match = rest.match(AMOUNT);
  if (!match) return null;
  const amount = Number(match[1].replace(',', '.')) * count * UNITS[match[2]].factor;
  return amount > 0 && product.price > 0 ? { value: product.price / amount, unit: UNITS[match[2]].unit } : null;
}

export function formatUnitPrice(price: UnitPrice): string {
  return `${formatPrice(price.value)}/${price.unit}`;
}

// The first hit of each chain is its best match; the cheapest of those wins. Where pack sizes are
// known for at least two of them, the price per kg or litre decides among those, so 1 kg is not beaten
// by 500 g. Hits without a known size (Lidl sends none) can't be compared then; they stay in the list.
export function cheapest(results: ChainResult[]): StoreProduct | null {
  const best = results.map((r) => r.products[0]).filter((p): p is StoreProduct => !!p);
  const units = best.map(unitPrice);
  const counts = { kg: 0, l: 0 };
  for (const u of units) if (u) counts[u.unit]++;
  const unit = counts.l > counts.kg ? 'l' : 'kg';
  const sized = best.filter((_, i) => units[i]?.unit === unit);
  const byPack = (list: StoreProduct[]) => list.reduce<StoreProduct | null>((w, p) => (!w || p.price < w.price ? p : w), null);
  if (sized.length < 2) return byPack(best);
  return sized.reduce((w, p) => (unitPrice(p)!.value < unitPrice(w)!.value ? p : w));
}

@Injectable({
  providedIn: 'root'
})
export class StorePrices {
  readonly chains = signal<Chain[]>([]);
  readonly prices = signal<ReadonlyMap<string, PriceState>>(new Map());
  private queue: string[] = [];
  private running = 0;
  private promotionsCache: { key: string; expires: number; value: Promise<ChainResult[]> } | null = null;

  constructor(private supabase: Supabase) {}

  async loadChains(): Promise<Chain[]> {
    const { data, error } = await this.supabase.client.from('store_preferences').select('chains').maybeSingle();
    if (error) throw error;
    const chains = ((data?.chains ?? []) as string[]).filter((c): c is Chain => CHAINS.some((k) => k.id === c));
    this.chains.set(chains);
    return chains;
  }

  async saveChains(chains: Chain[]) {
    const before = this.chains();
    const ordered = CHAINS.map((c) => c.id).filter((c) => chains.includes(c));
    this.chains.set(ordered);
    const { error } = await this.supabase.client
      .from('store_preferences')
      .upsert({ chains: ordered, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    if (error) {
      this.chains.set(before);
      throw error;
    }
    // Prices were searched for other stores
    this.prices.set(new Map());
    this.queue = [];
    this.promotionsCache = null;
  }

  private async invoke(body: Record<string, unknown>): Promise<ChainResult[]> {
    const { data, error } = await this.supabase.client.functions.invoke('store-prices', { body });
    if (error) throw error;
    return ((data as { results?: ChainResult[] })?.results ?? []);
  }

  // Looks up the prices of these items in the chosen stores, each name once
  request(names: string[]) {
    if (this.chains().length === 0) return;
    const known = this.prices();
    const now = Date.now();
    const stale = (key: string) => {
      const state = known.get(key);
      return !state || (state.retryAt !== undefined && state.retryAt <= now);
    };
    const fresh = [...new Set(names.map(priceKey))].filter((key) => key.length >= 2 && stale(key) && !this.queue.includes(key));
    if (fresh.length === 0) return;
    // A retry keeps what the stores that did answer found
    const next = new Map(known);
    for (const key of fresh) next.set(key, { status: 'loading', results: known.get(key)?.results ?? [] });
    this.prices.set(next);
    this.queue.push(...fresh);
    this.drain();
  }

  private update(keys: string[], state: PriceState) {
    const next = new Map(this.prices());
    for (const key of keys) next.set(key, state);
    this.prices.set(next);
  }

  private drain() {
    while (this.running < CONCURRENT && this.queue.length > 0) {
      const key = this.queue.shift()!;
      const chains = this.chains();
      this.running++;
      this.invoke({ action: 'search', term: key, chains })
        .then(
          (results): PriceState => ({ status: 'done', results, ...(results.some((r) => r.error) ? { retryAt: Date.now() + RETRY_MS } : {}) }),
          // Keeps what an earlier search found, the next try may bring the rest
          (): PriceState => ({ status: 'error', results: this.prices().get(key)?.results ?? [], retryAt: Date.now() + RETRY_MS })
        )
        .then((state) => {
          // Stores changed meanwhile: this answer is for the old ones
          if (chains === this.chains()) this.update([key], state);
        })
        .finally(() => {
          this.running--;
          this.drain();
        });
    }
  }

  // Current promotions of the chosen stores
  promotions(): Promise<ChainResult[]> {
    const chains = this.chains();
    const key = chains.join(',');
    if (this.promotionsCache && this.promotionsCache.key === key && this.promotionsCache.expires > Date.now()) {
      return this.promotionsCache.value;
    }
    const value = chains.length === 0 ? Promise.resolve([]) : this.invoke({ action: 'promotions', chains });
    this.promotionsCache = { key, expires: Date.now() + PROMOTIONS_MS, value };
    value.catch(() => (this.promotionsCache = null));
    return value;
  }
}
