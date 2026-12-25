import { UndoToast } from '../../components/undo-toast/undo-toast';
import { SwipeDelete } from '../../components/swipe-delete/swipe-delete';
import { Component, ElementRef, OnDestroy, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ShoppingItem, ShoppingList, ShoppingStore, quantityLabel } from '../../features/shopping/shopping-store';
import { ShoppingOffline, isNetworkError } from '../../features/shopping/shopping-offline';
import { MIN_SEARCH_LENGTH, Product, ProductSearch } from '../../features/shopping/product-search';
import { PriceState, StorePrices, StoreProduct, chainLabel, cheapest, formatPrice, formatUnitPrice, priceKey, unitPrice } from '../../features/shopping/store-prices';
import { DealPick, StoreDeals } from './store-deals/store-deals';
import { flyToCart } from '../../features/shopping/fly-to-cart';
import { Vault } from '../../features/crypto/vault';
import { Household, HouseholdStore } from '../../features/households/household-store';
import { ConfirmService } from '../../components/confirm/confirm';
import { Select, SelectOption } from '../../components/select/select';
import { IconButton } from '../../components/icon-button/icon-button';
import { GLASS, PageHeader } from '../../components/page-header/page-header';
import { TitleOption, TitlePicker } from '../../components/title-picker/title-picker';
import { errorMessage } from '../../services/error-message';
import { runBusy } from '../../services/busy';
import { readSetting, writeSetting } from '../../services/local-setting';

type ViewState = 'loading' | 'empty' | 'ready' | 'error';
type Panel = 'none' | 'new' | 'settings';

const SELECTED_LIST_KEY = 'shoppingSelectedList';
// Several changes from one save arrive close together; reload once
const RELOAD_DELAY_MS = 150;
// Search the product table once typing pauses, not on every key
const SEARCH_DELAY_MS = 250;
const OWN_SUGGESTIONS = 4;
// How long "… ist auf der Liste · Rückgängig" (or "… gelöscht") stays
const UNDO_MS = 4000;

// A deal put on the list: a new row (before = null) or one more of a row already there
interface DealAdd {
  item: ShoppingItem;
  before: ShoppingItem | null;
  counted: boolean;
  undone: boolean;
}

// One more of the same: nothing or a plain count goes up by one; "500 g" and the like stay a row of their own
export function oneMore(quantity: string | null): string | null {
  const text = quantity?.trim() ?? '';
  if (!text) return '2';
  return /^\d+$/.test(text) ? String(Number(text) + 1) : null;
}

// One row of the dropdown under the item input: an item typed before or a product
export type Suggestion = { kind: 'own'; name: string } | { kind: 'product'; product: Product };

// Without storage the first list opens next time
const rememberList = (id: string) => writeSetting(SELECTED_LIST_KEY, id);
const rememberedList = () => readSetting(SELECTED_LIST_KEY);

function optional(text: string): string | null {
  return text.trim() || null;
}

@Component({
  selector: 'app-shopping',
  imports: [PageHeader, TitlePicker, FormsModule, NgTemplateOutlet, RouterLink, Select, StoreDeals, IconButton, UndoToast, SwipeDelete],
  templateUrl: './shopping.html',
  host: { '(document:visibilitychange)': 'onVisibilityChange()', '(window:online)': 'onOnline()' },
})
export class Shopping implements OnDestroy {
  readonly state = signal<ViewState>('loading');
  readonly errorText = signal('');
  readonly panel = signal<Panel>('none');
  readonly busy = signal(false);

  readonly households = signal<Household[]>([]);
  // Households that switched the shopping module on; lists of other households stay hidden
  readonly shoppingHouseholds = computed(() => this.households().filter((h) => h.modules.includes('shopping')));
  private readonly allLists = signal<ShoppingList[]>([]);
  readonly lists = computed(() =>
    this.allLists().filter((l) => l.householdId === null || this.shoppingHouseholds().some((h) => h.id === l.householdId))
  );
  readonly listOptions = computed<SelectOption[]>(() => this.lists().map((l) => ({ value: l.id, label: this.listLabel(l) })));
  readonly userId = signal<string | null>(null);
  readonly list = signal<ShoppingList | null>(null);
  readonly listHousehold = computed(() => this.householdOf(this.list()));
  readonly isOwner = computed(() => this.list()?.ownerId === this.userId());
  readonly glass = GLASS;
  readonly listTitles = computed<TitleOption[]>(() =>
    this.lists().map((l) => {
      const household = this.householdOf(l);
      return { value: l.id, label: l.name, sub: household ? household.name : 'Privat', shared: !!household };
    })
  );
  // Phones switch between the list and the deals with two tabs
  readonly tabs = [
    { deals: false, label: 'Liste', icon: 'M3 4h2l2.2 10.5a2 2 0 0 0 2 1.5h7.6a2 2 0 0 0 2-1.5L20.5 8H6M10 20h.01M17 20h.01' },
    { deals: true, label: 'Läden & Aktionen', icon: 'M3 12V4.5A1.5 1.5 0 0 1 4.5 3H12l9 9-9 9-9-9zM7.5 7.5h.01' },
  ];

  readonly items = signal<ShoppingItem[]>([]);
  // The list the shown items belong to; while another list loads, nothing is kept for it
  private readonly itemsOf = signal<string | null>(null);
  readonly openItems = computed(() => this.items().filter((i) => !i.checked));
  // Most recently checked first, like a cart that fills up
  readonly checkedItems = computed(() =>
    this.items()
      .filter((i) => i.checked)
      .sort((a, b) => (b.checkedAt ?? '').localeCompare(a.checkedAt ?? ''))
  );
  readonly suggestions = signal<string[]>([]);

  // Dropdown under the item input
  private readonly query = signal('');
  readonly products = signal<Product[]>([]);
  readonly searching = signal(false);
  readonly searchFailed = signal(false);
  readonly suggestOpen = signal(false);
  readonly activeSuggestion = signal(-1);
  readonly suggestionRows = computed<Suggestion[]>(() => {
    const query = this.query().trim().toLowerCase();
    if (!query) return [];
    const own = this.suggestions()
      .filter((name) => name.toLowerCase().includes(query) && name.toLowerCase() !== query)
      .slice(0, OWN_SUGGESTIONS)
      .map((name): Suggestion => ({ kind: 'own', name }));
    return [...own, ...this.products().map((product): Suggestion => ({ kind: 'product', product }))];
  });
  readonly showSuggestions = computed(() => this.suggestOpen() && (this.suggestionRows().length > 0 || this.searching() || this.searchFailed()));

  // Prices of the chosen stores ("Läden & Aktionen")
  readonly dealsOpen = signal(false);
  // Deals added since the list tab was last open and still on the list: the count on the tab
  private readonly dealIds = signal<string[]>([]);
  readonly dealsAdded = computed(() => this.dealIds().filter((id) => this.items().some((i) => i.id === id)).length);
  // The deal just added, which "Rückgängig" takes off the list again
  readonly undoItem = computed(() => this.lastDeal()?.item ?? null);
  private readonly lastDeal = signal<DealAdd | null>(null);
  // The item just deleted with ×, which "Rückgängig" puts back
  readonly removedItem = signal<ShoppingItem | null>(null);
  private undoTimer: ReturnType<typeof setTimeout> | undefined;
  // Phones: both tabs keep the page still and scroll only the items or the deals
  readonly fillsScreen = computed(() => this.state() === 'ready' && this.panel() === 'none');
  readonly priceOpenId = signal<string | null>(null);
  readonly chainLabel = chainLabel;
  readonly formatPrice = formatPrice;

  // "2.40/kg" under a price, when the pack size is known
  unitLabel(product: StoreProduct): string | null {
    const price = unitPrice(product);
    return price && formatUnitPrice(price);
  }
  readonly quantityLabel = quantityLabel;

  // Form fields for "Neue Liste" and the list settings
  listName = '';
  householdChoice = 'private';

  // Form fields for a new item and for the item being edited
  newName = '';
  newQuantity = '';
  readonly editingId = signal<string | null>(null);
  editName = '';
  editQuantity = '';
  private readonly editInput = viewChild<ElementRef<HTMLInputElement>>('editInput');
  private readonly newItemInput = viewChild<ElementRef<HTMLInputElement>>('newItemInput');

  private unsubscribe: (() => void) | undefined;
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private loadToken = 0;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private searchAbort: AbortController | undefined;
  readonly vault = inject(Vault);

  constructor(
    private store: ShoppingStore,
    private householdStore: HouseholdStore,
    private confirm: ConfirmService,
    private productSearch: ProductSearch,
    readonly storePrices: StorePrices,
    private host: ElementRef<HTMLElement>,
    readonly offline: ShoppingOffline
  ) {
    this.init();
    // Keys arrived (unlocked after "Später", or a household key was shared): show what could not be read
    const startVersion = this.vault.keysVersion();
    effect(() => {
      if (this.vault.keysVersion() === startVersion) return;
      untracked(() => {
        if (this.state() === 'error') {
          this.state.set('loading');
          void this.init();
        } else if (this.allLists().some((l) => l.locked) || this.items().some((i) => i.locked)) {
          void this.reloadLists()
            .then(() => this.list.set(this.lists().find((l) => l.id === this.list()?.id) ?? this.list()))
            .catch(() => undefined);
          if (this.list()) this.scheduleReload();
        }
      });
    });
    // A change from the way that the server refused: say so and show the list as it is there
    effect(() => {
      const refused = this.offline.refused();
      if (refused === 0) return;
      this.offline.refused.set(0);
      this.errorText.set(refused === 1 ? 'Eine Änderung von unterwegs konnte nicht gespeichert werden.' : `${refused} Änderungen von unterwegs konnten nicht gespeichert werden.`);
      if (this.list()) this.scheduleReload();
    });
    // What is shown is kept on the device, so the list also opens without reception
    effect(() => {
      const list = this.list();
      const items = this.items();
      if (list && this.itemsOf() === list.id) this.offline.saveItems(list.id, items);
    });
    // Focus the name as soon as a row switches to editing
    effect(() => this.editInput()?.nativeElement.focus());
    // Prices for everything still to buy, once stores are chosen
    effect(() => {
      if (this.storePrices.chains().length > 0) this.storePrices.request(this.openItems().filter((i) => !i.locked).map((i) => i.name));
    });
  }

  ngOnDestroy() {
    this.unsubscribe?.();
    clearTimeout(this.reloadTimer);
    clearTimeout(this.undoTimer);
    this.stopSearch();
  }

  householdOf(list: ShoppingList | null): Household | null {
    return this.households().find((h) => h.id === list?.householdId) ?? null;
  }

  listLabel(list: ShoppingList): string {
    const household = this.householdOf(list);
    return `${list.name} · ${household ? household.name : 'Privat'}`;
  }

  async unlockVault() {
    try {
      await this.vault.ready(true);
    } catch {
      // "Später" again: the hint stays
    }
  }

  private async init() {
    try {
      const userId = await this.store.userId();
      this.userId.set(userId);
      this.offline.start(userId);
      await this.reloadLists();
      this.store.recentNames().then((names) => this.suggestions.set(names), () => undefined);
      // Without the store_preferences table (migration not run yet) the list works as before
      this.storePrices.loadChains().catch(() => undefined);
      const lists = this.lists();
      if (lists.length === 0) {
        this.openNewList();
        this.state.set('empty');
        return;
      }
      await this.selectList(lists.find((l) => l.id === rememberedList())?.id ?? lists[0].id);
    } catch (error) {
      this.fail(error);
    }
  }

  private async reloadLists() {
    try {
      const [lists, households] = await Promise.all([this.store.listLists(), this.householdStore.list()]);
      this.allLists.set(lists);
      this.households.set(households);
      this.offline.saveLists(lists, households);
    } catch (error) {
      // No reception: the lists as last seen on this device
      const saved = isNetworkError(error) ? this.offline.savedLists() : null;
      if (!saved) throw error;
      this.offline.offline.set(true);
      this.allLists.set(saved.lists);
      this.households.set(saved.households);
    }
  }

  async selectList(id: string) {
    const list = this.lists().find((l) => l.id === id);
    if (!list) return;
    this.clearToasts(); // "Rückgängig" belongs to the list it was shown for
    if (this.list()?.id !== list.id) this.showItems(null, []);
    this.list.set(list);
    this.panel.set('none');
    this.editingId.set(null);
    rememberList(list.id);
    this.unsubscribe?.();
    this.unsubscribe = this.store.subscribe(list.id, () => this.scheduleReload());
    if (this.state() !== 'ready') this.state.set('loading');
    try {
      await this.reloadItems();
      this.state.set('ready');
    } catch (error) {
      this.fail(error);
    }
  }

  // Back in the app (e.g. in the store after the phone was asleep): others may have changed the list meanwhile
  onVisibilityChange() {
    if (document.visibilityState === 'visible' && this.list()) this.scheduleReload();
  }

  // Reception is back: send what waited, then show what others changed meanwhile
  onOnline() {
    if (this.list()) this.scheduleReload();
  }

  private scheduleReload() {
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => this.reloadItems().catch((error) => this.errorText.set(errorMessage(error))), RELOAD_DELAY_MS);
  }

  private async reloadItems() {
    const list = this.list();
    if (!list) return;
    const token = ++this.loadToken;
    if (this.offline.pending().length > 0) await this.offline.flush();
    // A newer load or another list replaced this one meanwhile
    const show = (items: ShoppingItem[]) => token === this.loadToken && this.list()?.id === list.id && this.showItems(list.id, items);
    // Still changes waiting: the list on this device is newer than the one on the server
    const saved = this.offline.savedItems(list.id);
    if (this.offline.pending().length > 0 && saved) return void show(saved);
    try {
      const items = await this.store.listItems(list.id);
      this.offline.offline.set(false);
      show(items);
    } catch (error) {
      if (!isNetworkError(error) || !saved) throw error;
      this.offline.offline.set(true);
      show(saved);
    }
  }

  private showItems(listId: string | null, items: ShoppingItem[]) {
    this.items.set(items);
    this.itemsOf.set(listId);
  }

  // The + in the header: the most common action, adding an item
  focusNewItem() {
    if (this.dealsOpen()) this.showDeals(false);
    // After rendering: on phones the field is hidden while the offers are open
    setTimeout(() => {
      const input = this.newItemInput()?.nativeElement;
      input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      input?.focus();
    });
  }

  openNewList() {
    this.listName = '';
    this.householdChoice = 'private';
    this.errorText.set('');
    this.panel.set('new');
  }

  openSettings() {
    const list = this.list();
    if (!list) return;
    this.listName = list.locked ? '' : list.name;
    this.householdChoice = list.householdId ?? 'private';
    this.errorText.set('');
    this.panel.set('settings');
  }

  closePanel() {
    this.errorText.set('');
    this.panel.set('none');
  }

  private chosenHousehold(): string | null {
    return this.householdChoice === 'private' ? null : this.householdChoice;
  }

  createList() {
    return this.locked(async () => {
      if (!this.listName.trim()) {
        this.errorText.set('Bitte einen Namen eingeben');
        return;
      }
      this.errorText.set('');
      try {
        const list = await this.store.createList(this.listName.trim(), this.chosenHousehold());
        await this.reloadLists();
        await this.selectList(list.id);
      } catch (error) {
        this.errorText.set(errorMessage(error));
      }
    });
  }

  saveSettings() {
    return this.locked(async () => {
      const list = this.list();
      if (!list || !this.listName.trim()) return;
      this.errorText.set('');
      try {
        await this.store.updateList(list.id, { name: this.listName.trim(), householdId: this.chosenHousehold() });
        await this.reloadLists();
        this.list.set(this.lists().find((l) => l.id === list.id) ?? null);
        this.panel.set('none');
      } catch (error) {
        this.errorText.set(errorMessage(error));
      }
    });
  }

  deleteList() {
    return this.locked(async () => {
      const list = this.list();
      if (!list || !(await this.confirm.ask(`Liste „${list.name}“ mit allen Artikeln löschen?`, 'Löschen'))) return;
      try {
        await this.store.deleteList(list.id);
        this.unsubscribe?.();
        this.unsubscribe = undefined;
        await this.reloadLists();
        this.list.set(null);
        this.showItems(null, []);
        this.clearToasts();
        const next = this.lists()[0];
        if (next) {
          await this.selectList(next.id);
        } else {
          this.openNewList();
          this.state.set('empty');
        }
      } catch (error) {
        this.errorText.set(errorMessage(error));
      }
    });
  }

  onNameInput(value: string) {
    this.newName = value;
    this.query.set(value);
    this.suggestOpen.set(true);
    this.activeSuggestion.set(-1);
    this.stopSearch();
    this.products.set([]);
    this.searchFailed.set(false);
    if (value.trim().length < MIN_SEARCH_LENGTH) return;
    this.searching.set(true);
    this.searchTimer = setTimeout(() => this.runSearch(value), SEARCH_DELAY_MS);
  }

  private async runSearch(term: string) {
    const abort = new AbortController();
    this.searchAbort = abort;
    try {
      const products = await this.productSearch.search(term, abort.signal);
      if (!abort.signal.aborted) this.products.set(products);
    } catch {
      // Without the product database the own suggestions still work
      if (!abort.signal.aborted) this.searchFailed.set(true);
    } finally {
      if (!abort.signal.aborted) this.searching.set(false);
    }
  }

  private stopSearch() {
    clearTimeout(this.searchTimer);
    this.searchAbort?.abort();
    this.searching.set(false);
  }

  // Clicks inside the dropdown keep the focus; leaving the input closes it
  leaveSuggestions(event: FocusEvent) {
    const box = event.currentTarget as HTMLElement;
    if (!box.contains(event.relatedTarget as Node | null)) this.closeSuggestions();
  }

  closeSuggestions() {
    this.suggestOpen.set(false);
    this.activeSuggestion.set(-1);
  }

  onNameKeydown(event: KeyboardEvent) {
    const count = this.suggestionRows().length;
    if (!this.showSuggestions() || count === 0) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        this.activeSuggestion.update((i) => (event.key === 'ArrowDown' ? (i + 1) % count : (i <= 0 ? count : i) - 1));
        return;
      case 'Enter': {
        const row = this.suggestionRows()[this.activeSuggestion()];
        if (row) {
          event.preventDefault();
          this.choose(row);
        }
        return;
      }
      case 'Escape':
        this.closeSuggestions();
        return;
    }
  }

  // Picking a suggestion adds it right away, with the quantity typed so far
  choose(row: Suggestion) {
    this.newName = row.kind === 'own' ? row.name : row.product.name;
    return this.addItem(row.kind === 'product' ? row.product : null);
  }

  priceState(item: ShoppingItem): PriceState | undefined {
    return this.storePrices.prices().get(priceKey(item.name));
  }

  bestPrice(item: ShoppingItem): StoreProduct | null {
    return cheapest(this.priceState(item)?.results ?? []);
  }

  togglePrices(item: ShoppingItem) {
    this.priceOpenId.update((id) => (id === item.id ? null : item.id));
  }

  showDeals(open: boolean) {
    this.dealsOpen.set(open);
    if (!open) this.dealIds.set([]);
  }

  async addFromDeal(pick: DealPick) {
    // Phones: into the cart on the "Liste" tab (hidden on larger screens, where the list is in view).
    // It starts at once, while the item is being saved.
    const flight = flyToCart(pick.image, this.host.nativeElement.querySelector('[data-cart]'));
    const add = await this.addDeal(pick.name);
    if (!add) return;
    this.removedItem.set(null);
    this.lastDeal.set(add);
    clearTimeout(this.undoTimer);
    this.undoTimer = setTimeout(() => this.lastDeal.update((d) => (d === add ? null : d)), UNDO_MS);
    await flight;
    // The count goes up once it has landed, unless the list was opened or the add undone meanwhile
    if (this.dealsOpen() && !add.undone) {
      add.counted = true;
      this.dealIds.update((ids) => [...ids, add.item.id]);
    }
  }

  // The same product again (still to buy) raises the quantity of its row instead of adding a second one
  private async addDeal(name: string): Promise<DealAdd | null> {
    const before = this.openItems().find((i) => i.name.trim().toLowerCase() === name.trim().toLowerCase() && oneMore(i.quantity) !== null);
    if (!before) {
      this.newName = name;
      this.newQuantity = '';
      const item = await this.addItem();
      return item && { item, before: null, counted: false, undone: false };
    }
    const quantity = oneMore(before.quantity);
    this.errorText.set('');
    this.patchItem(before.id, { quantity });
    try {
      await this.offline.run({ kind: 'update', id: before.id, changes: { quantity } });
    } catch (error) {
      this.patchItem(before.id, { quantity: before.quantity });
      this.errorText.set(errorMessage(error));
      return null;
    }
    return { item: { ...before, quantity }, before, counted: false, undone: false };
  }

  async undoAdd() {
    const add = this.lastDeal();
    if (!add) return;
    clearTimeout(this.undoTimer);
    this.lastDeal.set(null);
    add.undone = true;
    if (add.counted) {
      this.dealIds.update((ids) => {
        const at = ids.lastIndexOf(add.item.id);
        return at < 0 ? ids : [...ids.slice(0, at), ...ids.slice(at + 1)];
      });
    }
    if (!add.before) {
      await this.deleteItem(add.item);
      return;
    }
    const quantity = add.before.quantity;
    this.patchItem(add.item.id, { quantity });
    try {
      await this.offline.run({ kind: 'update', id: add.item.id, changes: { quantity } });
    } catch (error) {
      this.patchItem(add.item.id, { quantity: add.item.quantity });
      this.errorText.set(errorMessage(error));
    }
  }

  productDetails(product: Product): string {
    return [product.brand, product.quantity].filter(Boolean).join(' · ');
  }

  async addItem(product: Product | null = null): Promise<ShoppingItem | null> {
    const list = this.list();
    const name = this.newName.trim();
    if (!list || !name) return null;
    const quantity = optional(this.newQuantity);
    this.newName = '';
    this.newQuantity = '';
    this.query.set('');
    this.stopSearch();
    this.products.set([]);
    this.closeSuggestions();
    this.errorText.set('');
    try {
      const item = await this.sendNewItem(list.id, name, quantity, product);
      // The realtime echo may already have brought it in
      this.items.update((items) => (items.some((i) => i.id === item.id) ? items : [...items, item]));
      if (!this.suggestions().some((s) => s.toLowerCase() === name.toLowerCase())) {
        this.suggestions.update((names) => [name, ...names]);
      }
      return item;
    } catch (error) {
      this.newName = name;
      this.newQuantity = quantity ?? '';
      this.errorText.set(errorMessage(error));
      return null;
    }
  }

  // Without reception the item gets its id here and is sent later
  private async sendNewItem(listId: string, name: string, quantity: string | null, product: Product | null): Promise<ShoppingItem> {
    const productInfo = product && { code: product.code, imageUrl: product.imageUrl };
    if (this.offline.pending().length === 0) {
      try {
        return await this.store.addItem(listId, name, quantity, productInfo);
      } catch (error) {
        if (!isNetworkError(error)) throw error;
      }
    }
    const item: ShoppingItem = {
      id: crypto.randomUUID(), listId, name, quantity, checked: false, createdAt: new Date().toISOString(), checkedAt: null,
      productCode: productInfo?.code ?? null, imageUrl: productInfo?.imageUrl ?? null,
    };
    await this.offline.run({ kind: 'add', item });
    return item;
  }

  // Optimistic: the row moves at once and goes back if saving fails
  async toggle(item: ShoppingItem) {
    const checked = !item.checked;
    const checkedAt = checked ? new Date().toISOString() : null;
    this.patchItem(item.id, { checked, checkedAt });
    try {
      await this.offline.run({ kind: 'update', id: item.id, changes: { checked, checkedAt } });
    } catch (error) {
      this.patchItem(item.id, { checked: item.checked, checkedAt: item.checkedAt });
      this.errorText.set(errorMessage(error));
    }
  }

  startEdit(item: ShoppingItem) {
    if (item.locked) return;
    this.editingId.set(item.id);
    this.editName = item.name;
    this.editQuantity = item.quantity ?? '';
  }

  cancelEdit() {
    this.editingId.set(null);
  }

  // Moving between name and quantity keeps editing; leaving the row saves
  leaveEdit(event: FocusEvent, item: ShoppingItem) {
    const row = event.currentTarget as HTMLElement;
    if (!row.contains(event.relatedTarget as Node | null)) this.saveEdit(item);
  }

  async saveEdit(item: ShoppingItem) {
    if (this.editingId() !== item.id) return;
    const name = this.editName.trim();
    const quantity = optional(this.editQuantity);
    this.editingId.set(null);
    if (!name || (name === item.name && quantity === item.quantity)) return;
    const renamed = name !== item.name;
    this.patchItem(item.id, renamed ? { name, quantity, productCode: null, imageUrl: null } : { quantity });
    try {
      await this.offline.run({ kind: 'update', id: item.id, changes: renamed ? { name, quantity } : { quantity } });
    } catch (error) {
      this.patchItem(item.id, { name: item.name, quantity: item.quantity, productCode: item.productCode, imageUrl: item.imageUrl });
      this.errorText.set(errorMessage(error));
    }
  }

  // The × on an item: gone at once, with "Rückgängig" for a few seconds
  async removeItem(item: ShoppingItem) {
    // Without its key the item cannot be saved again, so there is no "Rückgängig"
    if ((await this.deleteItem(item)) && !item.locked) {
      this.lastDeal.set(null);
      this.removedItem.set(item);
      clearTimeout(this.undoTimer);
      this.undoTimer = setTimeout(() => this.removedItem.update((i) => (i === item ? null : i)), UNDO_MS);
    }
  }

  private clearToasts() {
    clearTimeout(this.undoTimer);
    this.lastDeal.set(null);
    this.removedItem.set(null);
  }

  async undoRemove() {
    const item = this.removedItem();
    if (!item) return;
    clearTimeout(this.undoTimer);
    this.removedItem.set(null);
    this.items.update((items) => [...items.filter((i) => i.id !== item.id), item].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
    try {
      await this.offline.run({ kind: 'add', item });
    } catch (error) {
      this.items.update((items) => items.filter((i) => i.id !== item.id));
      this.errorText.set(errorMessage(error));
    }
  }

  private async deleteItem(item: ShoppingItem): Promise<boolean> {
    this.items.update((items) => items.filter((i) => i.id !== item.id));
    try {
      await this.offline.run({ kind: 'delete', id: item.id });
      return true;
    } catch (error) {
      this.items.update((items) => [...items, item]);
      this.errorText.set(errorMessage(error));
      return false;
    }
  }

  async clearChecked() {
    const list = this.list();
    const count = this.checkedItems().length;
    if (!list || count === 0) return;
    if (!(await this.confirm.ask(`${count} erledigte Artikel löschen?`, 'Löschen'))) return;
    const before = this.items();
    this.items.update((items) => items.filter((i) => !i.checked));
    try {
      await this.offline.run({ kind: 'deleteChecked', listId: list.id, ids: before.filter((i) => i.checked).map((i) => i.id) });
    } catch (error) {
      this.items.set(before);
      this.errorText.set(errorMessage(error));
    }
  }

  private patchItem(id: string, changes: Partial<ShoppingItem>) {
    this.items.update((items) => items.map((i) => (i.id === id ? { ...i, ...changes } : i)));
  }

  private fail(error: unknown) {
    this.errorText.set(errorMessage(error));
    this.state.set('error');
  }

  // Locks the buttons while a create / save / delete runs, so a double tap does not run it twice
  private locked(action: () => Promise<void>) {
    return runBusy(this.busy, action);
  }

}
