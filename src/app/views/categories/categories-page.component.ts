import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { RowMenuComponent } from '../../components/row-menu.component';
import { categoryUsage } from '../../domain/categories';
import { ConfirmDialogService } from '../../kit/confirm-dialog.service';
import { MoneyModalsService } from '../../services/money-modals.service';
import { MoneyStateService } from '../../services/money-state.service';

interface MoveSubDialogState {
  fromCat: string;
  sub: string;
  count: number;
}

interface ReassignDialogState {
  kind: 'category' | 'subcategory';
  cat: string;
  sub?: string;
  count: number;
}

function syncNativeDialog(el: HTMLDialogElement | undefined, shouldOpen: boolean): void {
  if (!el) return;
  if (shouldOpen && !el.open) el.showModal();
  else if (!shouldOpen && el.open) el.close();
}

@Component({
  selector: 'mm-categories-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RowMenuComponent],
  template: `
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 class="text-xl font-bold tracking-tight">Categories</h1>
        <p class="text-sm opacity-75">
          {{ expenseCats().length }} expense categories · {{ totalSubCount() }} subcategories
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <input
          type="search"
          class="input input-bordered input-sm w-52 max-w-full flex-1"
          placeholder="Search categories…"
          aria-label="Search categories"
          [value]="query()"
          (input)="query.set($any($event.target).value)"
        />
        <button
          id="add-category-btn"
          type="button"
          class="btn btn-primary btn-sm"
          (click)="addCategory()"
        >
          + Add category
        </button>
      </div>
    </div>

    <!-- Expense Categories -->
    @if (!filteredExpenseCats().length) {
      <div class="card bg-base-100 border border-base-300">
        <div class="card-body p-6 text-center text-sm opacity-75">
          @if (query().trim()) {
            No categories match "{{ query().trim() }}".
          } @else {
            No expense categories yet. Click "+ Add category" to create one.
          }
        </div>
      </div>
    } @else {
      <div id="category-list" class="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
        @for (entry of filteredExpenseCats(); track entry.cat) {
          <section
            class="card bg-base-100 border border-base-300 min-w-0"
            [attr.data-category]="entry.cat"
          >
            <div class="card-body p-4 gap-2 min-w-0">
              <div class="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-base-200">
                <div class="flex items-center gap-2 min-w-0">
                  <h2 class="text-base font-bold truncate">{{ entry.cat }}</h2>
                  @if (catCount(entry.cat) > 0) {
                    <button
                      type="button"
                      class="btn btn-xs rounded-full bg-base-200 border-0 font-normal px-2.5 whitespace-nowrap"
                      [attr.aria-label]="'View ' + catCount(entry.cat) + ' transactions in ' + entry.cat"
                      (click)="viewCategoryTx(entry.cat)"
                    >
                      {{ catCount(entry.cat) }} tx
                    </button>
                  } @else {
                    <span class="badge badge-outline badge-sm opacity-80 whitespace-nowrap">Unused</span>
                  }
                </div>
                <mm-row-menu [label]="'Actions for ' + entry.cat">
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    [attr.aria-label]="'Rename ' + entry.cat"
                    (click)="renameCategory(entry.cat)"
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs text-error"
                    [attr.aria-label]="'Delete ' + entry.cat"
                    (click)="requestDeleteCategory(entry.cat)"
                  >
                    Delete
                  </button>
                </mm-row-menu>
              </div>

              @if (!entry.subs.length) {
                <p class="text-xs opacity-80 py-1">No subcategories yet — add one below.</p>
              } @else {
                <ul class="flex flex-col">
                  @for (sub of entry.subs; track sub) {
                    <li class="flex items-center justify-between gap-2 border-b border-base-200 last:border-b-0">
                      <div class="flex items-center gap-2 min-w-0 flex-1">
                        <span class="text-sm truncate">{{ sub }}</span>
                        @if (subCount(entry.cat, sub) > 0) {
                          <span class="text-xs opacity-80 whitespace-nowrap">
                            {{ subCount(entry.cat, sub) }} tx
                          </span>
                        }
                      </div>
                      <mm-row-menu [label]="'Actions for ' + sub + ' in ' + entry.cat">
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm"
                          [attr.aria-label]="'Rename ' + sub + ' in ' + entry.cat"
                          (click)="renameSub(entry.cat, sub)"
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm"
                          [disabled]="expenseCats().length < 2"
                          [attr.aria-label]="'Move ' + sub + ' from ' + entry.cat"
                          (click)="openMoveSub(entry.cat, sub)"
                        >
                          Move
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm text-error"
                          [attr.aria-label]="'Delete ' + sub + ' from ' + entry.cat"
                          (click)="requestDeleteSub(entry.cat, sub)"
                        >
                          Delete
                        </button>
                      </mm-row-menu>
                    </li>
                  }
                </ul>
              }

              <div class="flex gap-2 mt-1 pt-1">
                <input
                  type="text"
                  class="input input-bordered input-xs flex-1 min-w-0"
                  placeholder="Add subcategory…"
                  [attr.aria-label]="'New subcategory in ' + entry.cat"
                  [value]="newSubDraft(entry.cat)"
                  (input)="setNewSubDraft(entry.cat, $any($event.target).value)"
                  (keydown.enter)="submitNewSub(entry.cat)"
                />
                <button
                  type="button"
                  class="btn btn-outline btn-xs"
                  [disabled]="!newSubDraft(entry.cat).trim()"
                  [attr.aria-label]="'Add subcategory to ' + entry.cat"
                  (click)="submitNewSub(entry.cat)"
                >
                  Add
                </button>
              </div>
            </div>
          </section>
        }
      </div>
    }

    <!-- Savings Category -->
    @if (showSavingsCard()) {
      <section class="card bg-base-100 border border-base-300" data-category="Savings">
        <div class="card-body p-4 gap-2">
          <div class="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-base-200">
            <div class="flex items-center gap-2">
              <h2 class="text-base font-bold">Savings</h2>
              <span class="badge badge-success badge-outline badge-sm">Savings kind</span>
              @if (catCount('Savings') > 0) {
                <button
                  type="button"
                  class="btn btn-xs rounded-full bg-base-200 border-0 font-normal px-2.5 whitespace-nowrap"
                  (click)="viewSavingsTx()"
                >
                  {{ catCount('Savings') }} tx
                </button>
              }
            </div>
          </div>
          <p class="text-xs opacity-70">
            Used when a transaction's type is set to Savings. Keep at least one Savings subcategory.
          </p>

          <ul class="flex flex-col">
            @for (sub of filteredSavingsSubs(); track sub) {
              <li class="flex items-center justify-between gap-2 border-b border-base-200 last:border-b-0">
                <div class="flex items-center gap-2 min-w-0 flex-1">
                  <span class="text-sm truncate">{{ sub }}</span>
                  @if (subCount('Savings', sub) > 0) {
                    <span class="text-xs opacity-80 whitespace-nowrap">
                      {{ subCount('Savings', sub) }} tx
                    </span>
                  }
                </div>
                <mm-row-menu [label]="'Actions for ' + sub + ' in ' + 'Savings'">
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    [attr.aria-label]="'Rename ' + sub + ' in Savings'"
                    (click)="renameSub('Savings', sub)"
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm text-error"
                    [disabled]="savingsSubs().length <= 1"
                    [attr.aria-label]="'Delete ' + sub + ' from Savings'"
                    (click)="requestDeleteSub('Savings', sub)"
                  >
                    Delete
                  </button>
                </mm-row-menu>
              </li>
            }
          </ul>

          <div class="flex gap-2 mt-1 pt-1 max-w-md">
            <input
              type="text"
              class="input input-bordered input-xs flex-1 min-w-0"
              placeholder="Add savings subcategory…"
              aria-label="New subcategory in Savings"
              [value]="newSubDraft('Savings')"
              (input)="setNewSubDraft('Savings', $any($event.target).value)"
              (keydown.enter)="submitNewSub('Savings')"
            />
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              [disabled]="!newSubDraft('Savings').trim()"
              aria-label="Add subcategory to Savings"
              (click)="submitNewSub('Savings')"
            >
              Add
            </button>
          </div>
        </div>
      </section>
    }

    <!-- Move Subcategory Dialog -->
    <dialog #moveDlg class="modal" (cancel)="cancelMove($event)">
      @if (moveState(); as m) {
        <div class="modal-box max-w-md flex flex-col gap-3">
          <h3 class="font-bold text-lg">Move "{{ m.sub }}"</h3>
          <p class="text-sm opacity-80">
            Move from <strong>{{ m.fromCat }}</strong> to another expense category.
            @if (m.count > 0) {
              {{ m.count }} saved transaction{{ m.count === 1 ? '' : 's' }} and learned rules will move automatically.
            }
          </p>
          <label class="form-control w-full">
            <span class="label-text text-xs mb-1">Destination category</span>
            <select
              class="select select-bordered select-sm w-full"
              aria-label="Destination category"
              (change)="moveDestCat.set($any($event.target).value)"
            >
              @for (c of moveTargetCats(); track c) {
                <option [value]="c" [selected]="moveDestCat() === c">{{ c }}</option>
              }
            </select>
          </label>
          @if (moveWillMerge()) {
            <p class="text-xs text-info">
              "{{ moveDestCat() }}" already has "{{ m.sub }}" — transactions and rules will merge into it.
            </p>
          }
          <div class="modal-action">
            <button type="button" class="btn btn-ghost" (click)="closeMove()">Cancel</button>
            <button
              id="move-sub-confirm"
              type="button"
              class="btn btn-primary"
              [disabled]="!moveDestCat()"
              (click)="confirmMove()"
            >
              Move subcategory
            </button>
          </div>
        </div>
      }
    </dialog>

    <!-- Reassign & Delete Dialog -->
    <dialog #reassignDlg class="modal" (cancel)="cancelReassign($event)">
      @if (reassignState(); as d) {
        <div class="modal-box max-w-md flex flex-col gap-3">
          <h3 class="font-bold text-lg">
            Delete "{{ d.kind === 'category' ? d.cat : d.sub }}"
          </h3>
          <p class="text-sm opacity-80">
            Used by <strong>{{ d.count }}</strong> transaction{{ d.count === 1 ? '' : 's' }}.
            Choose where to move them before deleting:
          </p>

          @if (d.cat === 'Savings') {
            @if (!reassignTargetSubs().length) {
              <p class="text-sm text-warning">
                Add another Savings subcategory first so these transactions have somewhere to move.
              </p>
            } @else {
              <label class="form-control w-full">
                <span class="label-text text-xs mb-1">Move to Savings subcategory</span>
                <select
                  class="select select-bordered select-sm w-full"
                  aria-label="Replacement subcategory"
                  (change)="reassignSub.set($any($event.target).value)"
                >
                  @for (s of reassignTargetSubs(); track s) {
                    <option [value]="s" [selected]="reassignSub() === s">{{ s }}</option>
                  }
                </select>
              </label>
            }
          } @else {
            @if (!reassignTargetCats().length) {
              <p class="text-sm text-warning">
                Add another expense category with at least one subcategory first so these transactions have somewhere to move.
              </p>
            } @else {
              <label class="form-control w-full">
                <span class="label-text text-xs mb-1">Move to category</span>
                <select
                  class="select select-bordered select-sm w-full"
                  aria-label="Replacement category"
                  (change)="onReassignCatChange($any($event.target).value)"
                >
                  @for (c of reassignTargetCats(); track c) {
                    <option [value]="c" [selected]="reassignCat() === c">{{ c }}</option>
                  }
                </select>
              </label>
              <label class="form-control w-full">
                <span class="label-text text-xs mb-1">Move to subcategory</span>
                <select
                  class="select select-bordered select-sm w-full"
                  aria-label="Replacement subcategory"
                  (change)="reassignSub.set($any($event.target).value)"
                >
                  @for (s of reassignTargetSubs(); track s) {
                    <option [value]="s" [selected]="reassignSub() === s">{{ s }}</option>
                  }
                </select>
              </label>
            }
          }

          <div class="modal-action">
            <button type="button" class="btn btn-ghost" (click)="closeReassign()">Cancel</button>
            <button
              id="reassign-delete-confirm"
              type="button"
              class="btn btn-error"
              [disabled]="!canConfirmReassign()"
              (click)="confirmReassign()"
            >
              Move &amp; Delete
            </button>
          </div>
        </div>
      }
    </dialog>
  `,
})
export class CategoriesPageComponent {
  readonly state = inject(MoneyStateService);
  private readonly modals = inject(MoneyModalsService);
  private readonly confirm = inject(ConfirmDialogService);
  private readonly router = inject(Router);

  private readonly moveDlg = viewChild<ElementRef<HTMLDialogElement>>('moveDlg');
  private readonly reassignDlg = viewChild<ElementRef<HTMLDialogElement>>('reassignDlg');

  readonly query = signal('');
  readonly subDrafts = signal<Record<string, string>>({});

  // Move subcategory modal state
  readonly moveState = signal<MoveSubDialogState | null>(null);
  readonly moveDestCat = signal('');

  // Reassign & delete modal state
  readonly reassignState = signal<ReassignDialogState | null>(null);
  readonly reassignCat = signal('');
  readonly reassignSub = signal('');

  readonly usage = computed(() => categoryUsage(this.state.tx()));

  readonly expenseCats = computed(() =>
    Object.keys(this.state.categories()).filter(c => c !== 'Savings'),
  );

  readonly savingsSubs = computed(() => this.state.categories()['Savings'] || []);

  readonly totalSubCount = computed(() =>
    Object.values(this.state.categories()).reduce((sum, list) => sum + list.length, 0),
  );

  readonly filteredExpenseCats = computed(() => {
    const q = this.query().trim().toLowerCase();
    const cats = this.state.categories();
    return this.expenseCats()
      .map(cat => {
        const subs = cats[cat] || [];
        if (!q) return { cat, subs };
        if (cat.toLowerCase().includes(q)) return { cat, subs };
        const matchedSubs = subs.filter(s => s.toLowerCase().includes(q));
        return matchedSubs.length ? { cat, subs: matchedSubs } : null;
      })
      .filter((x): x is { cat: string; subs: string[] } => x !== null);
  });

  readonly filteredSavingsSubs = computed(() => {
    const q = this.query().trim().toLowerCase();
    const subs = this.savingsSubs();
    if (!q || 'savings'.includes(q)) return subs;
    return subs.filter(s => s.toLowerCase().includes(q));
  });

  readonly showSavingsCard = computed(() => {
    const q = this.query().trim().toLowerCase();
    if (!q) return true;
    return 'savings'.includes(q) || this.filteredSavingsSubs().length > 0;
  });

  readonly moveTargetCats = computed(() => {
    const m = this.moveState();
    if (!m) return [];
    return this.expenseCats().filter(c => c !== m.fromCat);
  });

  readonly moveWillMerge = computed(() => {
    const m = this.moveState();
    const dest = this.moveDestCat();
    if (!m || !dest) return false;
    return (this.state.categories()[dest] || []).some(
      s => s.toLowerCase() === m.sub.toLowerCase(),
    );
  });

  readonly reassignTargetCats = computed(() => {
    const d = this.reassignState();
    if (!d || d.cat === 'Savings') return [];
    const cats = this.state.categories();
    return this.expenseCats().filter(c => {
      if (d.kind === 'category' && c === d.cat) return false;
      const subs = cats[c] || [];
      if (d.kind === 'subcategory' && c === d.cat) {
        return subs.some(s => s !== d.sub);
      }
      return subs.length > 0;
    });
  });

  readonly reassignTargetSubs = computed(() => {
    const d = this.reassignState();
    if (!d) return [];
    if (d.cat === 'Savings') {
      return this.savingsSubs().filter(s => s !== d.sub);
    }
    const targetCat = this.reassignCat();
    const subs = this.state.categories()[targetCat] || [];
    if (d.kind === 'subcategory' && targetCat === d.cat) {
      return subs.filter(s => s !== d.sub);
    }
    return subs;
  });

  readonly canConfirmReassign = computed(() => {
    const d = this.reassignState();
    if (!d) return false;
    if (d.cat === 'Savings') return Boolean(this.reassignSub());
    return Boolean(this.reassignCat() && this.reassignSub());
  });

  constructor() {
    effect(() => {
      const m = this.moveState();
      queueMicrotask(() => syncNativeDialog(this.moveDlg()?.nativeElement, Boolean(m)));
    });
    effect(() => {
      const r = this.reassignState();
      queueMicrotask(() => syncNativeDialog(this.reassignDlg()?.nativeElement, Boolean(r)));
    });
  }

  catCount(cat: string): number {
    return this.usage().byCat[cat] || 0;
  }

  subCount(cat: string, sub: string): number {
    return this.usage().bySub[cat]?.[sub] || 0;
  }

  newSubDraft(cat: string): string {
    return this.subDrafts()[cat] || '';
  }

  setNewSubDraft(cat: string, val: string): void {
    this.subDrafts.update(prev => ({ ...prev, [cat]: val }));
  }

  async submitNewSub(cat: string): Promise<void> {
    const val = this.newSubDraft(cat).trim();
    if (!val) return;
    if (await this.state.addSub(cat, val)) {
      this.setNewSubDraft(cat, '');
    }
  }

  async addCategory(): Promise<void> {
    const name = await this.modals.askText('New category', {
      label: 'Category name',
      action: 'Add',
    });
    if (name) await this.state.addCategory(name);
  }

  async renameCategory(cat: string): Promise<void> {
    const next = await this.modals.askText(`Rename "${cat}"`, {
      label: 'New category name',
      initial: cat,
      action: 'Rename',
      note: this.catCount(cat)
        ? `Updates ${this.catCount(cat)} transaction(s), learned rules, and any budget set on this category.`
        : undefined,
    });
    if (next && next.trim() !== cat) {
      await this.state.renameCategory(cat, next);
    }
  }

  async renameSub(cat: string, sub: string): Promise<void> {
    const count = this.subCount(cat, sub);
    const next = await this.modals.askText(`Rename "${sub}"`, {
      label: `New subcategory name in ${cat}`,
      initial: sub,
      action: 'Rename',
      note: count ? `Updates ${count} transaction(s) and learned rules.` : undefined,
    });
    if (next && next.trim() !== sub) {
      await this.state.renameSubcategory(cat, sub, next);
    }
  }

  openMoveSub(fromCat: string, sub: string): void {
    const targets = this.expenseCats().filter(c => c !== fromCat);
    if (!targets.length) return;
    this.moveDestCat.set(targets[0]);
    this.moveState.set({ fromCat, sub, count: this.subCount(fromCat, sub) });
  }

  closeMove(): void {
    this.moveState.set(null);
  }

  cancelMove(e: Event): void {
    e.preventDefault();
    this.closeMove();
  }

  async confirmMove(): Promise<void> {
    const m = this.moveState();
    const dest = this.moveDestCat();
    if (!m || !dest) return;
    const ok = await this.state.moveSubcategory(m.fromCat, m.sub, dest);
    if (ok) this.closeMove();
  }

  async requestDeleteCategory(cat: string): Promise<void> {
    const count = this.catCount(cat);
    if (count === 0) {
      const ok = await this.confirm.confirm(
        `Delete "${cat}"?`,
        'This category has no saved transactions and will be removed along with its subcategories.',
        'Delete',
      );
      if (ok) await this.state.deleteCategory(cat);
      return;
    }
    this.reassignState.set({ kind: 'category', cat, count });
    const cats = this.reassignTargetCats();
    const firstCat = cats[0] || '';
    this.reassignCat.set(firstCat);
    this.reassignSub.set((this.state.categories()[firstCat] || [])[0] || '');
  }

  async requestDeleteSub(cat: string, sub: string): Promise<void> {
    if (cat === 'Savings' && this.savingsSubs().length <= 1) return;
    const count = this.subCount(cat, sub);
    if (count === 0) {
      const ok = await this.confirm.confirm(
        `Delete "${sub}"?`,
        `Remove "${sub}" from ${cat}? No saved transactions use it.`,
        'Delete',
      );
      if (ok) await this.state.deleteSubcategory(cat, sub);
      return;
    }
    this.reassignState.set({ kind: 'subcategory', cat, sub, count });
    if (cat === 'Savings') {
      this.reassignCat.set('Savings');
      const otherSubs = this.savingsSubs().filter(s => s !== sub);
      this.reassignSub.set(otherSubs[0] || '');
    } else {
      const cats = this.reassignTargetCats();
      const firstCat = cats.includes(cat) ? cat : cats[0] || '';
      this.reassignCat.set(firstCat);
      const firstSubs = (this.state.categories()[firstCat] || []).filter(
        s => !(firstCat === cat && s === sub),
      );
      this.reassignSub.set(firstSubs[0] || '');
    }
  }

  onReassignCatChange(nextCat: string): void {
    this.reassignCat.set(nextCat);
    const d = this.reassignState();
    const subs = (this.state.categories()[nextCat] || []).filter(
      s => !(d?.kind === 'subcategory' && nextCat === d.cat && s === d.sub),
    );
    this.reassignSub.set(subs[0] || '');
  }

  closeReassign(): void {
    this.reassignState.set(null);
  }

  cancelReassign(e: Event): void {
    e.preventDefault();
    this.closeReassign();
  }

  async confirmReassign(): Promise<void> {
    const d = this.reassignState();
    if (!d || !this.canConfirmReassign()) return;
    const target = {
      cat: d.cat === 'Savings' ? 'Savings' : this.reassignCat(),
      sub: this.reassignSub(),
    };
    const ok =
      d.kind === 'category'
        ? await this.state.deleteCategory(d.cat, target)
        : await this.state.deleteSubcategory(d.cat, d.sub!, target);
    if (ok) this.closeReassign();
  }

  viewCategoryTx(cat: string): void {
    this.state.filter.set({ cat });
    void this.router.navigateByUrl('/tx');
  }

  viewSavingsTx(): void {
    this.state.filter.set({ show: 'savings' });
    void this.router.navigateByUrl('/tx');
  }
}
