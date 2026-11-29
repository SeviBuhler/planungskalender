import { ChainResult, StorePrices, StoreProduct, cheapest, formatUnitPrice, priceKey, unitPrice } from './store-prices';
import { Supabase } from '../../services/supabase';

function product(chain: StoreProduct['chain'], price: number): StoreProduct {
  return { chain, id: chain, name: 'Milch', brand: null, size: null, price, regularPrice: null, promotion: null, validUntil: null, imageUrl: null, url: null };
}

function fakeSupabase(invoke: (body: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>) {
  const upserts: unknown[] = [];
  const client = {
    functions: { invoke: (_name: string, options: { body: Record<string, unknown> }) => invoke(options.body) },
    from: () => ({
      select: () => ({ maybeSingle: async () => ({ data: { chains: ['lidl', 'migros', 'rewe'] }, error: null }) }),
      upsert: async (row: unknown) => {
        upserts.push(row);
        return { error: null };
      },
    }),
  };
  return { supabase: { client } as unknown as Supabase, upserts };
}

describe('store prices', () => {
  it('picks the cheapest best match over all stores', () => {
    const results: ChainResult[] = [
      { chain: 'migros', products: [product('migros', 1.85), product('migros', 0.9)] },
      { chain: 'aldi', products: [product('aldi', 1.49)] },
      { chain: 'denner', products: [], error: 'Laden gerade nicht erreichbar' },
    ];
    expect(cheapest(results)?.chain).toBe('aldi');
    expect(cheapest([])).toBeNull();
    expect(priceKey('  Bio   Milch ')).toBe('bio milch');
  });

  it('reads the price per kg or litre from the pack size', () => {
    const at = (price: number, size: string | null) => unitPrice({ price, size });
    expect(at(2, '500 g')).toEqual({ value: 4, unit: 'kg' });
    expect(at(3, '1,5 l')).toEqual({ value: 2, unit: 'l' });
    expect(at(3, '6 x 0.5 l')).toEqual({ value: 1, unit: 'l' });
    expect(at(1, '75cl')?.unit).toBe('l');
    expect(at(1, '75cl')?.value).toBeCloseTo(1.333, 3);
    expect(at(1.2, '2 dl')?.value).toBeCloseTo(6, 6);
    expect(at(4, '1kg')).toEqual({ value: 4, unit: 'kg' });
    expect(at(2, '4 Stk à 125 g')).toEqual({ value: 4, unit: 'kg' });
    expect(at(2, '3 Stück à 250g')?.value).toBeCloseTo(2.667, 3);
    expect(at(6.6, '2 x 6 x 33 cl')?.value).toBeCloseTo(1.667, 3);
    expect(at(2, '500 gr')).toEqual({ value: 4, unit: 'kg' });
    for (const size of [null, '', '10 Stück', 'ca. 500 g', '0 g', 'gross', '2 Gläser', '500 gramm']) expect(at(1, size)).toBeNull();
    expect(at(0, '500 g')).toBeNull();
    expect(formatUnitPrice({ value: 2.4, unit: 'kg' })).toBe('2.40/kg');
  });

  it('compares packs of different size by the price per kg', () => {
    const sized = (chain: StoreProduct['chain'], price: number, size: string | null) => ({ ...product(chain, price), size });
    const results: ChainResult[] = [
      { chain: 'migros', products: [sized('migros', 2.5, '500 g')] }, // 5.00/kg
      { chain: 'coop', products: [sized('coop', 4, '1 kg')] }, // 4.00/kg
    ];
    expect(cheapest(results)?.chain).toBe('coop');
    // A store without sizes (Lidl) does not undo the comparison of the others
    expect(cheapest([...results, { chain: 'lidl', products: [sized('lidl', 3, null)] }])?.chain).toBe('coop');
    // Fewer than two sizes in the same unit: the plain price decides
    expect(cheapest([results[0], { chain: 'aldi', products: [sized('aldi', 2, '1 l')] }])?.chain).toBe('aldi');
    expect(cheapest([results[1], { chain: 'lidl', products: [sized('lidl', 3, null)] }])?.chain).toBe('lidl');
  });

  it('loads only known stores and saves them in a fixed order', async () => {
    const { supabase, upserts } = fakeSupabase(async () => ({ data: { results: [] }, error: null }));
    const stores = new StorePrices(supabase);
    expect(await stores.loadChains()).toEqual(['lidl', 'migros']);
    await stores.saveChains(['lidl', 'aldi']);
    expect(stores.chains()).toEqual(['aldi', 'lidl']);
    expect(upserts).toEqual([expect.objectContaining({ chains: ['aldi', 'lidl'] })]);
  });

  it('searches each item once, two at a time', async () => {
    const pending: { body: Record<string, unknown>; resolve: () => void }[] = [];
    const { supabase } = fakeSupabase((body) => new Promise((resolve) => {
      pending.push({ body, resolve: () => resolve({ data: { results: [{ chain: 'aldi', products: [product('aldi', 1)] }] }, error: null }) });
    }));
    const stores = new StorePrices(supabase);
    stores.chains.set(['aldi']);
    stores.request(['Milch', 'milch ', 'Brot', 'Eier']);
    expect(pending.map((p) => p.body['term'])).toEqual(['milch', 'brot']);
    expect(stores.prices().get('eier')?.status).toBe('loading');
    pending[0].resolve();
    await new Promise((r) => setTimeout(r));
    expect(stores.prices().get('milch')?.status).toBe('done');
    expect(pending.map((p) => p.body['term'])).toEqual(['milch', 'brot', 'eier']);
    stores.request(['Milch']);
    expect(pending).toHaveLength(3);
  });

  it('does nothing without stores and marks failed searches', async () => {
    const { supabase } = fakeSupabase(async () => ({ data: null, error: { message: 'offline' } }));
    const stores = new StorePrices(supabase);
    stores.request(['Milch']);
    expect(stores.prices().size).toBe(0);
    stores.chains.set(['migros']);
    stores.request(['Milch']);
    await new Promise((r) => setTimeout(r));
    expect(stores.prices().get('milch')?.status).toBe('error');
  });

  it('tries a failed search again after five minutes, not before', async () => {
    let fail = true;
    let calls = 0;
    const { supabase } = fakeSupabase(async () => {
      calls++;
      return fail ? { data: null, error: { message: 'offline' } } : { data: { results: [{ chain: 'migros', products: [product('migros', 2)] }] }, error: null };
    });
    const stores = new StorePrices(supabase);
    stores.chains.set(['migros']);
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    stores.request(['Milch']);
    await new Promise((r) => setTimeout(r));
    expect(stores.prices().get('milch')?.status).toBe('error');

    now.mockReturnValue(start + 60_000);
    stores.request(['Milch']);
    await new Promise((r) => setTimeout(r));
    expect(calls).toBe(1);

    fail = false;
    now.mockReturnValue(start + 5 * 60_000 + 1);
    stores.request(['Milch']);
    expect(stores.prices().get('milch')?.status).toBe('loading');
    await new Promise((r) => setTimeout(r));
    expect(calls).toBe(2);
    expect(stores.prices().get('milch')?.status).toBe('done');
    expect(stores.prices().get('milch')?.retryAt).toBeUndefined();
    now.mockRestore();
  });

  it('asks again later when one store did not answer, keeping the other results meanwhile', async () => {
    let calls = 0;
    const { supabase } = fakeSupabase(async () => {
      calls++;
      return { data: { results: [{ chain: 'migros', products: [product('migros', 2)] }, { chain: 'coop', products: [], error: 'down' }] }, error: null };
    });
    const stores = new StorePrices(supabase);
    stores.chains.set(['migros', 'coop']);
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    stores.request(['Milch']);
    await new Promise((r) => setTimeout(r));
    expect(stores.prices().get('milch')?.retryAt).toBe(start + 5 * 60_000);

    now.mockReturnValue(start + 6 * 60_000);
    stores.request(['Milch']);
    expect(stores.prices().get('milch')?.results.length).toBe(2); // still shown while loading
    await new Promise((r) => setTimeout(r));
    expect(calls).toBe(2);
    now.mockRestore();
  });

  it('keeps what an earlier search found when the retry fails completely', async () => {
    let fail = false;
    const { supabase } = fakeSupabase(async () =>
      fail ? { data: null, error: { message: 'offline' } } : { data: { results: [{ chain: 'migros', products: [product('migros', 2)] }, { chain: 'coop', products: [], error: 'down' }] }, error: null });
    const stores = new StorePrices(supabase);
    stores.chains.set(['migros', 'coop']);
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    stores.request(['Milch']);
    await new Promise((r) => setTimeout(r));
    fail = true;
    now.mockReturnValue(start + 6 * 60_000);
    stores.request(['Milch']);
    await new Promise((r) => setTimeout(r));
    expect(stores.prices().get('milch')?.status).toBe('error');
    expect(cheapest(stores.prices().get('milch')!.results)?.chain).toBe('migros');
    now.mockRestore();
  });
});
