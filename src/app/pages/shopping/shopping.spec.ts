import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Shopping, oneMore } from './shopping';
import { ShoppingItem, ShoppingList, ShoppingStore } from '../../features/shopping/shopping-store';
import { Household, HouseholdStore } from '../../features/households/household-store';
import { ConfirmService } from '../../components/confirm/confirm';
import { Product, ProductSearch } from '../../features/shopping/product-search';
import { signal } from '@angular/core';
import { Chain, ChainResult, PriceState, StorePrices, priceKey } from '../../features/shopping/store-prices';

const ME = 'user-a';

// In-memory stand-ins for the Supabase tables
class FakeHouseholdStore {
  households: Household[] = [];
  async list() { return [...this.households]; }
}

class FakeShoppingStore {
  lists: ShoppingList[] = [];
  items: ShoppingItem[] = [];
  listeners = new Map<string, () => void>();
  failNextUpdate = false;
  // No reception: every request fails like fetch does
  noReception = false;
  private reach() {
    if (this.noReception) throw { message: 'TypeError: Failed to fetch', code: '' };
  }
  private nextId = 1;
  private clock = 0;

  async userId() { return ME; }
  keysReady() { return true; }
  async listLists() { this.reach(); return [...this.lists]; }
  async createList(name: string, householdId: string | null) {
    const list = { id: `l${this.nextId++}`, name, ownerId: ME, householdId };
    this.lists.push(list);
    return list;
  }
  async updateList(id: string, changes: { name?: string; householdId?: string | null }) {
    this.lists = this.lists.map((l) => (l.id === id ? { ...l, ...changes } : l));
  }
  async deleteList(id: string) {
    this.lists = this.lists.filter((l) => l.id !== id);
    this.items = this.items.filter((i) => i.listId !== id);
  }
  async listItems(listId: string) { this.reach(); return this.items.filter((i) => i.listId === listId).map((i) => ({ ...i })); }
  async addItem(listId: string, name: string, quantity: string | null, product: { code: string; imageUrl: string | null } | null = null) { this.reach();
    const item = {
      id: `i${this.nextId++}`, listId, name, quantity, checked: false, createdAt: String(this.clock++), checkedAt: null,
      productCode: product?.code ?? null, imageUrl: product?.imageUrl ?? null,
    };
    this.items.push(item);
    return { ...item };
  }
  async updateItem(id: string, changes: { name?: string; quantity?: string | null; checked?: boolean; checkedAt?: string | null }) { this.reach();
    if (this.failNextUpdate) {
      this.failNextUpdate = false;
      throw new Error('offline');
    }
    const product = changes.name !== undefined ? { productCode: null, imageUrl: null } : {};
    const checkedAt = changes.checked === undefined ? {} : { checkedAt: changes.checked ? (changes.checkedAt ?? 'now') : null };
    this.items = this.items.map((i) => (i.id === id ? { ...i, ...changes, ...product, ...checkedAt } : i));
  }
  failDelete = false;
  async deleteItem(id: string) { this.reach();
    if (this.failDelete) throw new Error('offline');
    this.items = this.items.filter((i) => i.id !== id);
  }
  restored: string[] = [];
  async restoreItem(item: ShoppingItem) { this.reach();
    this.restored.push(item.id);
    this.items.push({ ...item });
  }
  async deleteChecked(listId: string) { this.reach(); this.items = this.items.filter((i) => i.listId !== listId || !i.checked); }
  async recentNames() { return ['Milch']; }
  subscribe(listId: string, onChange: () => void) {
    this.listeners.set(listId, onChange);
    return () => this.listeners.delete(listId);
  }
}

const VOLLMILCH: Product = {
  code: '7613404110285',
  name: 'Vollmilch',
  brand: 'Migros',
  quantity: '1 l',
  imageUrl: 'https://images.openfoodfacts.org/images/products/761/340/411/0285/front_de.3.200.jpg',
};

class FakeStorePrices {
  chains = signal<Chain[]>([]);
  prices = signal<ReadonlyMap<string, PriceState>>(new Map());
  requested: string[][] = [];
  promotionResults: ChainResult[] = [];
  async loadChains() {
    return this.chains();
  }
  async saveChains(chains: Chain[]) {
    this.chains.set(chains);
  }
  request(names: string[]) {
    this.requested.push(names);
  }
  async promotions() {
    return this.promotionResults;
  }
  setPrices(name: string, results: ChainResult[]) {
    this.prices.set(new Map([...this.prices(), [priceKey(name), { status: 'done', results }]]));
  }
}

class FakeProductSearch {
  terms: string[] = [];
  fail = false;
  async search(term: string) {
    this.terms.push(term);
    if (this.fail) throw new Error('offline');
    return term.toLowerCase().startsWith('mil') ? [VOLLMILCH] : [];
  }
}

describe('Shopping', () => {
  let store: FakeShoppingStore;
  let products: FakeProductSearch;
  let storePrices: FakeStorePrices;
  let households: FakeHouseholdStore;
  let fixture: ComponentFixture<Shopping>;
  let component: Shopping;

  async function create() {
    await TestBed.configureTestingModule({
      imports: [Shopping],
      providers: [
        provideRouter([]),
        { provide: ShoppingStore, useValue: store },
        { provide: HouseholdStore, useValue: households },
        { provide: ProductSearch, useValue: products },
        { provide: StorePrices, useValue: storePrices },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Shopping);
    component = fixture.componentInstance;
    await fixture.whenStable();
  }

  async function add(name: string, quantity = '') {
    component.newName = name;
    component.newQuantity = quantity;
    await component.addItem();
  }

  beforeEach(() => {
    localStorage.clear();
    store = new FakeShoppingStore();
    households = new FakeHouseholdStore();
    products = new FakeProductSearch();
    storePrices = new FakeStorePrices();
  });

  it('asks for a first list when there is none', async () => {
    await create();
    expect(component.state()).toBe('empty');
    expect(component.panel()).toBe('new');

    component.listName = 'Wocheneinkauf';
    await component.createList();
    expect(component.state()).toBe('ready');
    expect(component.list()?.name).toBe('Wocheneinkauf');
    expect(component.list()?.householdId).toBeNull();
    expect(store.listeners.has(component.list()!.id)).toBe(true);
  });

  it('jumps to the new item field from the + in the header, closing the offers', async () => {
    await create();
    component.listName = 'Wocheneinkauf';
    await component.createList();
    component.showDeals(true);
    fixture.detectChanges();
    await fixture.whenStable();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    component.focusNewItem();
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));
    expect(component.dealsOpen()).toBe(false);
    const input = fixture.nativeElement.querySelector('input[name=newName]') as HTMLInputElement | null;
    expect(input).toBeTruthy();
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('shares a list only with households that use the shopping module', async () => {
    households.households = [
      { id: 'h1', name: 'WG', inviteCode: 'A', memberCount: 2, modules: ['shopping'] },
      { id: 'h2', name: 'Familie', inviteCode: 'B', memberCount: 4, modules: ['finance'] },
    ];
    store.lists = [
      { id: 'l-wg', name: 'WG', ownerId: 'user-b', householdId: 'h1' },
      { id: 'l-fam', name: 'Familie', ownerId: 'user-b', householdId: 'h2' },
    ];
    await create();
    expect(component.shoppingHouseholds().map((h) => h.id)).toEqual(['h1']);
    expect(component.lists().map((l) => l.id)).toEqual(['l-wg']);
    expect(component.listOptions()[0].label).toBe('WG · WG');
    expect(component.isOwner()).toBe(false);
  });

  it('deletes an item with × and puts it back with "Rückgängig"', async () => {
    await create();
    component.listName = 'Wocheneinkauf';
    await component.createList();
    await add('Milch');
    await add('Brot');
    await add('Käse');
    const brot = component.items().find((i) => i.name === 'Brot')!;

    await component.removeItem(brot);
    expect(component.items().map((i) => i.name)).toEqual(['Milch', 'Käse']);
    expect(store.items.some((i) => i.id === brot.id)).toBe(false);
    expect(component.removedItem()?.id).toBe(brot.id);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=status]')?.textContent).toContain('Brot');

    await component.undoRemove();
    expect(component.removedItem()).toBeNull();
    expect(store.restored).toEqual([brot.id]);
    expect(component.items().map((i) => i.name)).toEqual(['Milch', 'Brot', 'Käse']);
    expect(store.items.find((i) => i.id === brot.id)).toEqual(brot);
  });

  it('drops the undo when another list is opened', async () => {
    store.lists = [
      { id: 'l1', name: 'Eins', ownerId: ME, householdId: null },
      { id: 'l2', name: 'Zwei', ownerId: ME, householdId: null },
    ];
    await create();
    await component.selectList('l1');
    await add('Milch');
    await component.removeItem(component.items()[0]);
    expect(component.removedItem()).not.toBeNull();
    await component.selectList('l2');
    expect(component.removedItem()).toBeNull();
    await component.undoRemove();
    expect(store.restored).toEqual([]);
  });

  it('keeps the item and offers no undo when deleting fails', async () => {
    await create();
    component.listName = 'Wocheneinkauf';
    await component.createList();
    await add('Milch');
    store.failDelete = true;
    await component.removeItem(component.items()[0]);
    expect(component.items().map((i) => i.name)).toEqual(['Milch']);
    expect(component.removedItem()).toBeNull();
    expect(component.errorText()).toBe('offline');
  });

  it('adds, checks and edits items', async () => {
    store.lists = [{ id: 'l1', name: 'Einkauf', ownerId: ME, householdId: null }];
    await create();

    await add('  Brot ');
    await add('Milch', '2 l');
    expect(component.newName).toBe('');
    await add('   ');
    expect(component.openItems().map((i) => [i.name, i.quantity])).toEqual([['Brot', null], ['Milch', '2 l']]);
    expect(component.suggestions()).toEqual(['Brot', 'Milch']);

    const brot = component.openItems()[0];
    await component.toggle(brot);
    expect(component.openItems().map((i) => i.name)).toEqual(['Milch']);
    expect(component.checkedItems().map((i) => i.name)).toEqual(['Brot']);
    expect(store.items.find((i) => i.id === brot.id)?.checked).toBe(true);

    const milch = component.openItems()[0];
    component.startEdit(milch);
    component.editName = 'Hafermilch';
    component.editQuantity = '';
    await component.saveEdit(milch);
    expect(component.editingId()).toBeNull();
    expect(component.openItems()[0]).toMatchObject({ name: 'Hafermilch', quantity: null });
    expect(store.items.find((i) => i.id === milch.id)?.name).toBe('Hafermilch');
  });

  it('puts an item back when saving fails', async () => {
    store.lists = [{ id: 'l1', name: 'Einkauf', ownerId: ME, householdId: null }];
    await create();
    await add('Eier');

    store.failNextUpdate = true;
    await component.toggle(component.openItems()[0]);
    expect(component.openItems().map((i) => i.name)).toEqual(['Eier']);
    expect(component.errorText()).toBe('offline');
  });

  it('clears checked items after confirming', async () => {
    store.lists = [{ id: 'l1', name: 'Einkauf', ownerId: ME, householdId: null }];
    await create();
    await add('Äpfel');
    await add('Reis');
    await component.toggle(component.openItems()[0]);

    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    await component.clearChecked();
    expect(component.items().map((i) => i.name)).toEqual(['Reis']);
    expect(store.items.map((i) => i.name)).toEqual(['Reis']);
  });

  it('reloads when another member changes the list', async () => {
    store.lists = [{ id: 'l1', name: 'Einkauf', ownerId: ME, householdId: null }];
    await create();
    vi.useFakeTimers();
    try {
      store.items.push({ id: 'x', listId: 'l1', name: 'Kaffee', quantity: null, checked: false, createdAt: '9', checkedAt: null, productCode: null, imageUrl: null });
      store.listeners.get('l1')!();
      await vi.advanceTimersByTimeAsync(200);
      expect(component.openItems().map((i) => i.name)).toEqual(['Kaffee']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reloads the list when the app comes back to the front', async () => {
    store.lists = [{ id: 'l1', name: 'Einkauf', ownerId: ME, householdId: 'h1' }];
    households.households = [{ id: 'h1', name: 'Wir', inviteCode: 'A', memberCount: 2, modules: ['shopping'] }];
    await create();
    vi.useFakeTimers();
    try {
      // Added by the other member while this phone was asleep, so no realtime message arrived
      store.items.push({ id: 'x', listId: 'l1', name: 'Kaffee', quantity: null, checked: false, createdAt: '9', checkedAt: null, productCode: null, imageUrl: null });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(200);
      expect(component.openItems().map((i) => i.name)).toEqual(['Kaffee']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('locks creating a list while it is being saved', async () => {
    await create();
    component.listName = 'Wocheneinkauf';
    await Promise.all([component.createList(), component.createList()]);
    expect(store.lists.length).toBe(1);
  });

  it('makes the list private or shares it from the settings', async () => {
    households.households = [{ id: 'h1', name: 'WG', inviteCode: 'A', memberCount: 2, modules: ['shopping'] }];
    store.lists = [{ id: 'l1', name: 'Einkauf', ownerId: ME, householdId: null }];
    await create();

    component.openSettings();
    component.householdChoice = 'h1';
    await component.saveSettings();
    expect(component.listHousehold()?.name).toBe('WG');
    expect(store.lists[0].householdId).toBe('h1');
  });

  it('says when the product search is not reachable and keeps the own suggestions', async () => {
    await create();
    component.suggestions.set(['Milchreis']);
    products.fail = true;
    vi.useFakeTimers();
    try {
      component.onNameInput('milc');
      await vi.advanceTimersByTimeAsync(500);
      expect(component.searchFailed()).toBe(true);
      expect(component.showSuggestions()).toBe(true);
      expect(component.suggestionRows()).toEqual([{ kind: 'own', name: 'Milchreis' }]);
      component.onNameInput('milch');
      expect(component.searchFailed()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('suggests own items and Open Food Facts products while typing', async () => {
    store.lists = [{ id: 'l1', name: 'Einkauf', ownerId: ME, householdId: null }];
    await create();
    component.suggestions.set(['Milchreis', 'Brot']);
    vi.useFakeTimers();
    try {
      component.onNameInput('mi');
      expect(component.suggestionRows()).toEqual([{ kind: 'own', name: 'Milchreis' }]);
      component.onNameInput('mil');
      component.onNameInput('milc');
      await vi.advanceTimersByTimeAsync(500);
      // Only the last term reaches the product database
      expect(products.terms).toEqual(['milc']);
      expect(component.suggestionRows().map((r) => r.kind)).toEqual(['own', 'product']);
      expect(component.searching()).toBe(false);
    } finally {
      vi.useRealTimers();
    }

    component.newQuantity = '2';
    component.onNameKeydown(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    component.onNameKeydown(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    component.onNameKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    expect(component.openItems()).toMatchObject([
      { name: 'Vollmilch', quantity: '2', productCode: VOLLMILCH.code, imageUrl: VOLLMILCH.imageUrl },
    ]);
    expect(component.showSuggestions()).toBe(false);
    expect(component.newName).toBe('');

    // Renaming drops the product picture, changing the quantity keeps it
    const item = component.openItems()[0];
    component.startEdit(item);
    component.editQuantity = '3';
    await component.saveEdit(item);
    expect(component.openItems()[0].imageUrl).toBe(VOLLMILCH.imageUrl);
    component.startEdit(component.openItems()[0]);
    component.editName = 'Hafermilch';
    await component.saveEdit(component.openItems()[0]);
    expect(component.openItems()[0]).toMatchObject({ name: 'Hafermilch', imageUrl: null, productCode: null });
    expect(store.items[0].imageUrl).toBeNull();
  });

  it('shows the cheapest store price per item and the prices of all stores on click', async () => {
    await create();
    component.listName = 'Wocheneinkauf';
    await component.createList();
    await add('Milch');
    await add('Brot');
    fixture.detectChanges();
    // Without chosen stores nothing is searched
    expect(storePrices.requested).toEqual([]);

    storePrices.chains.set(['migros', 'aldi']);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(storePrices.requested.at(-1)).toEqual(['Milch', 'Brot']);

    const milk = (price: number, chain: Chain, promotion: string | null = null) => ({
      chain, id: chain, name: 'Vollmilch', brand: null, size: '1 l', price, regularPrice: null, promotion, validUntil: null, imageUrl: null, url: null,
    });
    storePrices.setPrices('Milch', [
      { chain: 'migros', products: [milk(1.85, 'migros')] },
      { chain: 'aldi', products: [milk(1.49, 'aldi', '-20%')] },
    ]);
    fixture.detectChanges();
    const item = component.openItems().find((i) => i.name === 'Milch')!;
    expect(component.bestPrice(item)?.chain).toBe('aldi');
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('[aria-label="Preise für Milch"]');
    expect(button.textContent).toContain('1.49');
    expect(button.textContent).toContain('Aldi');
    expect(button.textContent).toContain('Aktion');

    button.click();
    fixture.detectChanges();
    const details: string = fixture.nativeElement.textContent;
    expect(details).toContain('1.85');
    expect(details).toContain('ohne Gewähr');
  });

  it('adds a promotion to the list', async () => {
    await create();
    component.listName = 'Wocheneinkauf';
    await component.createList();
    component.showDeals(true);
    await component.addFromDeal({ name: 'Rohschinken', image: null });
    await component.addFromDeal({ name: 'Brie', image: null });
    expect(component.openItems().map((i) => i.name)).toEqual(['Rohschinken', 'Brie']);
    expect(component.dealsAdded()).toBe(2);

    // "Rückgängig" takes the last one off the list again
    expect(component.undoItem()?.name).toBe('Brie');
    await component.undoAdd();
    expect(component.openItems().map((i) => i.name)).toEqual(['Rohschinken']);
    expect(component.dealsAdded()).toBe(1);
    expect(component.undoItem()).toBeNull();

    // Opening the list clears the count
    component.showDeals(false);
    expect(component.dealsAdded()).toBe(0);
  });

  it('raises the quantity when the same promotion is added again', async () => {
    await create();
    component.listName = 'Wocheneinkauf';
    await component.createList();
    component.showDeals(true);
    await component.addFromDeal({ name: 'Brie', image: null });
    await component.addFromDeal({ name: 'brie', image: null });
    await component.addFromDeal({ name: 'Brie', image: null });
    expect(component.openItems().map((i) => [i.name, i.quantity])).toEqual([['Brie', '3']]);
    expect(component.dealsAdded()).toBe(3);
    expect(component.undoItem()?.quantity).toBe('3');

    // Undo takes one off again instead of the whole row
    await component.undoAdd();
    expect(component.openItems().map((i) => [i.name, i.quantity])).toEqual([['Brie', '2']]);
    expect(component.dealsAdded()).toBe(2);
    expect(store.items.map((i) => i.quantity)).toEqual(['2']);
  });

  it('counts up in steps of one and leaves other quantities alone', () => {
    expect(oneMore(null)).toBe('2');
    expect(oneMore(' 4 ')).toBe('5');
    expect(oneMore('500 g')).toBeNull();
    expect(oneMore('1,5')).toBeNull();
  });

  describe('without reception', () => {
    async function openList() {
      store.lists = [{ id: 'l1', name: 'Wocheneinkauf', ownerId: ME, householdId: null }];
      store.items = [
        { id: 'a', listId: 'l1', name: 'Milch', quantity: '2', checked: false, createdAt: '1', checkedAt: null, productCode: null, imageUrl: null },
        { id: 'b', listId: 'l1', name: 'Brot', quantity: null, checked: false, createdAt: '2', checkedAt: null, productCode: null, imageUrl: null },
      ];
      await create();
      fixture.detectChanges();
    }
    const banner = () => (fixture.nativeElement as HTMLElement).querySelector('[role=status]')?.textContent ?? '';

    it('checks items off and adds new ones, and sends them in order once reception is back', async () => {
      await openList();
      store.noReception = true;
      await component.toggle(component.items()[0]);
      await add('Butter');
      await component.saveEdit({ ...component.items()[1] }); // not editing: nothing happens
      fixture.detectChanges();
      expect(component.errorText()).toBe('');
      expect(component.checkedItems().map((i) => i.name)).toEqual(['Milch']);
      expect(component.openItems().map((i) => i.name)).toEqual(['Brot', 'Butter']);
      expect(banner()).toContain('2 Änderungen werden gesendet, sobald du wieder Empfang hast.');
      // Reception back, before the list is loaded again
      store.noReception = false;
      component.onOnline();
      await vi.waitFor(() => expect(component.offline.pending()).toEqual([]));
      await vi.waitFor(() => expect(store.items.find((i) => i.name === 'Butter')).toBeDefined());
      expect(store.items.find((i) => i.id === 'a')?.checked).toBe(true);
      fixture.detectChanges();
      expect(banner()).not.toContain('Offline');
    });

    it('opens the list as last seen on this device when there is no reception at all', async () => {
      await openList();
      await component.toggle(component.items()[1]);
      fixture.detectChanges();
      fixture.destroy();
      TestBed.resetTestingModule();
      store.noReception = true;
      await create();
      fixture.detectChanges();
      expect(component.state()).toBe('ready');
      expect(component.list()?.name).toBe('Wocheneinkauf');
      expect(component.checkedItems().map((i) => i.name)).toEqual(['Brot']);
      expect(banner()).toContain('Offline: du siehst die Liste, wie sie zuletzt auf diesem Gerät war.');
    });

    it('keeps changes made without reception over the next start and does not show the older server list', async () => {
      await openList();
      store.noReception = true;
      await component.removeItem(component.items()[0]);
      fixture.destroy();
      TestBed.resetTestingModule();
      store.noReception = false;
      await create();
      expect(store.items.map((i) => i.name)).toEqual(['Brot']); // sent on the way in
      expect(component.items().map((i) => i.name)).toEqual(['Brot']);
      expect(component.offline.pending()).toEqual([]);
    });

    it('still reports other errors and puts the item back', async () => {
      await openList();
      store.failNextUpdate = true;
      await component.toggle(component.items()[0]);
      expect(component.errorText()).toBe('offline');
      expect(component.items()[0].checked).toBe(false);
      expect(component.offline.pending()).toEqual([]);
    });

    it('deletes only the items checked here once reception is back', async () => {
      await openList();
      vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
      store.noReception = true;
      await component.toggle(component.items()[0]);
      await component.clearChecked();
      // Meanwhile someone else checks Brot
      store.items = store.items.map((i) => (i.id === 'b' ? { ...i, checked: true } : i));
      store.noReception = false;
      component.onOnline();
      await vi.waitFor(() => expect(component.offline.pending()).toEqual([]));
      expect(store.items.map((i) => i.name)).toEqual(['Brot']);
    });

    it('keeps each list apart when switching lists without reception', async () => {
      store.lists = [{ id: 'l1', name: 'Migros', ownerId: ME, householdId: null }, { id: 'l2', name: 'Coop', ownerId: ME, householdId: null }];
      store.items = [
        { id: 'a', listId: 'l1', name: 'Milch', quantity: null, checked: false, createdAt: '1', checkedAt: null, productCode: null, imageUrl: null },
        { id: 'b', listId: 'l2', name: 'Brot', quantity: null, checked: false, createdAt: '2', checkedAt: null, productCode: null, imageUrl: null },
      ];
      store.lists.push({ id: 'l3', name: 'Neu', ownerId: ME, householdId: null });
      await create();
      fixture.detectChanges();
      await component.selectList('l2');
      fixture.detectChanges();
      await component.selectList('l1');
      fixture.detectChanges();
      store.noReception = true;
      await component.selectList('l2');
      fixture.detectChanges();
      expect(component.items().map((i) => i.name)).toEqual(['Brot']);
      await component.selectList('l1');
      fixture.detectChanges();
      expect(component.items().map((i) => i.name)).toEqual(['Milch']);
      // Never opened on this device: an error, not the items of another list
      await component.selectList('l3');
      fixture.detectChanges();
      expect(component.items()).toEqual([]);
      expect(component.state()).toBe('error');
      expect(localStorage.getItem('fortwo.shoppingOffline')).not.toContain('"l3":[');
    });

    it('sends what waited with the next change once reception is back, even without an online event', async () => {
      await openList();
      store.noReception = true;
      await component.toggle(component.items()[0]);
      const checkedAt = component.items()[0].checkedAt;
      store.noReception = false;
      await add('Butter');
      await vi.waitFor(() => expect(component.offline.pending()).toEqual([]));
      expect(store.items.find((i) => i.id === 'a')).toMatchObject({ checked: true, checkedAt });
      expect(store.items.some((i) => i.name === 'Butter')).toBe(true);
    });

    it('says so when the server refuses a change sent later in the background', async () => {
      await openList();
      store.noReception = true;
      await component.toggle(component.items()[0]);
      store.noReception = false;
      store.failNextUpdate = true; // e.g. no longer allowed
      await add('Butter');
      await vi.waitFor(() => expect(component.offline.pending()).toEqual([]));
      fixture.detectChanges();
      await vi.waitFor(() => expect(component.errorText()).toBe('Eine Änderung von unterwegs konnte nicht gespeichert werden.'));
    });

    it('forgets the kept lists when another user logs in on this device', async () => {
      await openList();
      fixture.destroy();
      TestBed.resetTestingModule();
      store.userId = async () => 'user-b';
      store.noReception = true;
      await create();
      expect(component.state()).toBe('error');
      expect(localStorage.getItem('fortwo.shoppingOffline')).toBeNull();
    });
  });
});
