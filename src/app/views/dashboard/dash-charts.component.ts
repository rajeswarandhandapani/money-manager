import { ChangeDetectionStrategy, Component, DestroyRef, type Signal, computed, inject, input, output, signal } from '@angular/core';
import { fmt, fmtShort } from '../../domain/format';
import { MONTH_NAMES, type RunningTotalSavedPoint } from '../../domain/report';
import { barPath, niceScale } from '../../kit/chart-kit';

export interface ChartTipState {
  xPct: number;
  yPx: number;
  title: string;
  lines: string[];
}

export interface ShareItem {
  income: number;
  expense: number;
  savings: number;
  left: number;
  expensePct: number;
  savingsPct: number;
  leftPct: number;
}

const CAT_COLORS = [
  'var(--mm-c1)',
  'var(--mm-c2)',
  'var(--mm-c3)',
  'var(--mm-c4)',
  'var(--mm-c5)',
  'var(--mm-c6)',
];

function shortMonth(ym: string): string {
  const m = +ym.slice(5, 7) - 1;
  return MONTH_NAMES[m]?.slice(0, 3) ?? ym;
}

function fullMonthYear(ym: string): string {
  const m = +ym.slice(5, 7) - 1;
  return `${MONTH_NAMES[m] ?? ''} ${ym.slice(0, 4)}`;
}

function ticksFor(top: number, step: number): number[] {
  const out: number[] = [];
  for (let v = 0; v <= top + step * 0.01; v += step) out.push(Math.round(v));
  return out;
}

/** Tracks whether the viewport is phone-width (< 640px) so SVGs can render at native proportions. */
export function useNarrowChart(): Signal<boolean> {
  const destroyRef = inject(DestroyRef);
  if (typeof window === 'undefined' || !window.matchMedia) {
    return signal(false).asReadonly();
  }
  const mq = window.matchMedia('(max-width: 639.98px)');
  const narrow = signal(mq.matches);
  const onChange = (e: MediaQueryListEvent) => narrow.set(e.matches);
  mq.addEventListener('change', onChange);
  destroyRef.onDestroy(() => mq.removeEventListener('change', onChange));
  return narrow.asReadonly();
}

function tipTransform(xPct: number): string {
  if (xPct < 22) return 'translate(-10%, -112%)';
  if (xPct > 78) return 'translate(-90%, -112%)';
  return 'translate(-50%, -112%)';
}

function shouldShowMonthLabel(
  index: number,
  total: number,
  isActive: boolean,
  activeIndex: number,
  narrow: boolean,
): boolean {
  if (!narrow || total <= 7) return true;
  if (isActive) return true;
  if (activeIndex >= 0 && Math.abs(index - activeIndex) === 1) return false;
  return index % 2 === 0;
}

/* ============================================================
 * 1. Grouped Income vs Expense (+ Savings) Bars
 * ============================================================ */
@Component({
  selector: 'mm-grouped-bars-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="legend">
      <span><i class="swatch" style="--swatch: var(--mm-income)"></i>Income</span>
      <span><i class="swatch" style="--swatch: var(--mm-expense)"></i>Expense</span>
      <span><i class="swatch" style="--swatch: var(--mm-savings)"></i>Set aside</span>
    </div>
    <div class="chart-plot relative">
      <svg
        [attr.viewBox]="'0 0 ' + W() + ' ' + H()"
        class="w-full h-auto block select-none"
        role="img"
        aria-label="Income and expense by month"
        (pointerleave)="tip.set(null)"
      >
        @for (t of yTicks(); track t) {
          <line
            [attr.x1]="padL()"
            [attr.x2]="W() - padR"
            [attr.y1]="yOf(t)"
            [attr.y2]="yOf(t)"
            [attr.class]="t === 0 ? 'zero-line' : 'chart-grid'"
            stroke-width="1"
          />
          <text [attr.x]="padL() - 8" [attr.y]="yOf(t) + 4" text-anchor="end" class="tick">{{ fmtShort(t) }}</text>
        }
        @for (b of bars(); track b.ym) {
          @if (b.active) {
            <rect
              [attr.x]="b.slotX + 2"
              [attr.y]="padT - 4"
              [attr.width]="Math.max(0, b.slotW - 4)"
              [attr.height]="plotH() + 8"
              rx="6"
              class="active-col"
            />
          }
          @if (b.incomePath) {
            <path [attr.d]="b.incomePath" style="fill: var(--mm-income)" />
          }
          @if (b.expensePath) {
            <path [attr.d]="b.expensePath" style="fill: var(--mm-expense)" />
          }
          @if (b.savingsPath) {
            <path [attr.d]="b.savingsPath" style="fill: var(--mm-savings)" />
          }
          @if (b.showLabel) {
            <text
              [attr.x]="b.cx"
              [attr.y]="H() - 8"
              text-anchor="middle"
              class="tick"
              [class.strong-tick]="b.active"
            >
              {{ b.label }}
            </text>
          }
          <rect
            fill="transparent"
            class="pickable"
            [attr.x]="b.slotX"
            [attr.y]="padT"
            [attr.width]="b.slotW"
            [attr.height]="plotH()"
            (pointerenter)="showTip(b)"
            (pointerdown)="showTip(b)"
            (click)="pickMonth.emit(b.ym)"
          />
        }
      </svg>
      <div
        class="chart-tip absolute z-20 pointer-events-none bg-neutral text-neutral-content text-xs rounded-md px-2.5 py-1.5 shadow-md whitespace-nowrap"
        [hidden]="!tip()"
        [style.left.%]="tip()?.xPct ?? 50"
        [style.top.px]="tip()?.yPx ?? 0"
        [style.transform]="tipTransform(tip()?.xPct ?? 50)"
      >
        <div class="font-semibold">{{ tip()?.title }}</div>
        @for (line of tip()?.lines || []; track $index) {
          <div>{{ line }}</div>
        }
      </div>
    </div>
  `,
})
export class GroupedBarsChartComponent {
  readonly months = input.required<string[]>();
  readonly income = input.required<number[]>();
  readonly expense = input.required<number[]>();
  readonly savings = input<number[]>([]);
  readonly activeMonth = input<string | null>(null);
  readonly pickMonth = output<string>();

  readonly narrow = useNarrowChart();
  readonly W = computed(() => (this.narrow() ? 360 : 640));
  readonly H = computed(() => (this.narrow() ? 225 : 240));
  readonly padL = computed(() => (this.narrow() ? 46 : 52));
  readonly padR = 10;
  readonly padT = 16;
  readonly padB = 28;
  readonly plotH = computed(() => this.H() - this.padT - this.padB);

  readonly fmtShort = fmtShort;
  readonly tipTransform = tipTransform;
  readonly Math = Math;
  readonly tip = signal<ChartTipState | null>(null);

  private readonly scale = computed(() => {
    const peak = Math.max(1000, ...this.income(), ...this.expense(), ...this.savings());
    return niceScale(peak);
  });

  readonly yTicks = computed(() => ticksFor(this.scale().top, this.scale().step));

  yOf(val: number): number {
    const base = this.padT + this.plotH();
    return base - (Math.max(0, val) / this.scale().top) * this.plotH();
  }

  readonly bars = computed(() => {
    const list = this.months();
    const inc = this.income();
    const exp = this.expense();
    const sav = this.savings();
    const active = this.activeMonth();
    const isNarrow = this.narrow();
    const n = Math.max(1, list.length);
    const activeIdx = active ? list.indexOf(active) : -1;
    const plotW = this.W() - this.padL() - this.padR;
    const slotW = plotW / n;
    const bw = Math.min(18, Math.max(4.5, (slotW - (isNarrow && n > 6 ? 7 : 12)) / 3));
    const gap = Math.min(2, bw * 0.18);
    const base = this.padT + this.plotH();
    return list.map((ym, i) => {
      const slotX = this.padL() + i * slotW;
      const cx = slotX + slotW / 2;
      const incVal = inc[i] || 0;
      const expVal = exp[i] || 0;
      const savVal = sav[i] || 0;
      const isActive = ym === active;
      return {
        ym,
        label: shortMonth(ym),
        slotX,
        slotW,
        cx,
        inc: incVal,
        exp: expVal,
        sav: savVal,
        active: isActive,
        showLabel: shouldShowMonthLabel(i, n, isActive, activeIdx, isNarrow),
        incomePath: incVal > 0 ? barPath(cx - bw * 1.5 - gap, base, this.yOf(incVal), bw) : '',
        expensePath: expVal > 0 ? barPath(cx - bw * 0.5, base, this.yOf(expVal), bw) : '',
        savingsPath: savVal > 0 ? barPath(cx + bw * 0.5 + gap, base, this.yOf(savVal), bw) : '',
      };
    });
  });

  showTip(b: { ym: string; cx: number; inc: number; exp: number; sav: number }): void {
    const totalSaved = b.inc - b.exp;
    const left = totalSaved - b.sav;
    this.tip.set({
      xPct: (b.cx / this.W()) * 100,
      yPx: Math.min(this.yOf(b.inc), this.yOf(b.exp)),
      title: fullMonthYear(b.ym),
      lines: [
        `Income ${fmt(b.inc)} · Expense ${fmt(b.exp)}`,
        `Total saved ${fmt(totalSaved)}${b.sav > 0 ? ` (Set aside ${fmt(b.sav)} · Cash left ${fmt(left)})` : ''}`,
      ],
    });
  }
}

/* ============================================================
 * 2. Share of Income (100% Share Bars)
 * ============================================================ */
@Component({
  selector: 'mm-share-bars-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="legend">
      <span><i class="swatch" style="--swatch: var(--mm-expense)"></i>Expense</span>
      <span><i class="swatch" style="--swatch: var(--mm-savings)"></i>Set aside</span>
      <span><i class="swatch" style="--swatch: var(--mm-left)"></i>Cash left</span>
    </div>
    <div class="chart-plot relative">
      <svg
        [attr.viewBox]="'0 0 ' + W() + ' ' + H()"
        class="w-full h-auto block select-none"
        role="img"
        aria-label="Share of monthly income spent, saved, or left over"
        (pointerleave)="tip.set(null)"
      >
        @for (t of [0, 25, 50, 75, 100]; track t) {
          <line
            [attr.x1]="padL()"
            [attr.x2]="W() - padR"
            [attr.y1]="yOf(t)"
            [attr.y2]="yOf(t)"
            [attr.class]="t === 0 ? 'zero-line' : 'chart-grid'"
            stroke-width="1"
          />
          <text [attr.x]="padL() - 8" [attr.y]="yOf(t) + 4" text-anchor="end" class="tick">{{ t }}%</text>
        }
        @for (col of cols(); track col.ym) {
          @if (col.active) {
            <rect
              [attr.x]="col.slotX + 2"
              [attr.y]="padT - 4"
              [attr.width]="Math.max(0, col.slotW - 4)"
              [attr.height]="plotH() + 8"
              rx="6"
              class="active-col"
            />
          }
          @for (seg of col.segments; track seg.key) {
            <rect
              [attr.x]="col.x"
              [attr.y]="seg.y"
              [attr.width]="col.bw"
              [attr.height]="seg.h"
              [style.fill]="seg.fill"
              class="seg-rect"
              rx="2"
            />
            @if (col.bw >= 22 && seg.h >= 22) {
              <text
                [attr.x]="col.cx"
                [attr.y]="seg.y + seg.h / 2"
                dominant-baseline="central"
                text-anchor="middle"
                class="seg-label"
                [class.tiny]="col.bw < 34"
                [class.neutral]="seg.key === 'left'"
              >{{ Math.round(seg.pct) }}%</text>
            }
          }
          @if (col.showLabel) {
            <text
              [attr.x]="col.cx"
              [attr.y]="H() - 8"
              text-anchor="middle"
              class="tick"
              [class.strong-tick]="col.active"
            >
              {{ col.label }}
            </text>
          }
          <rect
            fill="transparent"
            class="pickable"
            [attr.x]="col.slotX"
            [attr.y]="padT"
            [attr.width]="col.slotW"
            [attr.height]="plotH()"
            (pointerenter)="showTip(col)"
            (pointerdown)="showTip(col)"
            (click)="pickMonth.emit(col.ym)"
          />
        }
      </svg>
      <div
        class="chart-tip absolute z-20 pointer-events-none bg-neutral text-neutral-content text-xs rounded-md px-2.5 py-1.5 shadow-md whitespace-nowrap"
        [hidden]="!tip()"
        [style.left.%]="tip()?.xPct ?? 50"
        [style.top.px]="tip()?.yPx ?? 0"
        [style.transform]="tipTransform(tip()?.xPct ?? 50)"
      >
        <div class="font-semibold">{{ tip()?.title }}</div>
        @for (line of tip()?.lines || []; track $index) {
          <div>{{ line }}</div>
        }
      </div>
    </div>
  `,
})
export class ShareBarsChartComponent {
  readonly months = input.required<string[]>();
  readonly items = input.required<ShareItem[]>();
  readonly activeMonth = input<string | null>(null);
  readonly pickMonth = output<string>();

  readonly narrow = useNarrowChart();
  readonly W = computed(() => (this.narrow() ? 360 : 640));
  readonly H = computed(() => (this.narrow() ? 225 : 240));
  readonly padL = computed(() => (this.narrow() ? 42 : 44));
  readonly padR = 10;
  readonly padT = 16;
  readonly padB = 28;
  readonly plotH = computed(() => this.H() - this.padT - this.padB);
  readonly Math = Math;
  readonly tipTransform = tipTransform;

  readonly tip = signal<ChartTipState | null>(null);

  yOf(pct: number): number {
    return this.padT + this.plotH() * (1 - Math.min(100, Math.max(0, pct)) / 100);
  }

  readonly cols = computed(() => {
    const list = this.months();
    const shares = this.items();
    const active = this.activeMonth();
    const isNarrow = this.narrow();
    const n = Math.max(1, list.length);
    const activeIdx = active ? list.indexOf(active) : -1;
    const plotW = this.W() - this.padL() - this.padR;
    const slotW = plotW / n;
    const bw = Math.min(38, Math.max(12, slotW - (isNarrow && n > 6 ? 7 : 12)));
    const pH = this.plotH();
    return list.map((ym, i) => {
      const s = shares[i] || { income: 0, expense: 0, savings: 0, left: 0, expensePct: 0, savingsPct: 0, leftPct: 0 };
      const slotX = this.padL() + i * slotW;
      const cx = slotX + slotW / 2;
      const x = cx - bw / 2;
      const totalPct = s.expensePct + s.savingsPct + s.leftPct;
      const scale = totalPct > 100 ? 100 / totalPct : 1;
      const parts = [
        { key: 'expense', barPct: s.expensePct * scale, pct: s.expensePct, fill: 'var(--mm-expense)' },
        { key: 'savings', barPct: s.savingsPct * scale, pct: s.savingsPct, fill: 'var(--mm-savings)' },
        { key: 'left', barPct: s.leftPct * scale, pct: s.leftPct, fill: 'var(--mm-left)' },
      ];
      let cursor = this.padT + pH;
      const segments = parts
        .filter(p => p.barPct > 0.5)
        .map(p => {
          const h = (p.barPct / 100) * pH;
          cursor -= h;
          return { key: p.key, pct: p.pct, y: cursor, h, fill: p.fill };
        });
      const isActive = ym === active;
      return {
        ym,
        label: shortMonth(ym),
        slotX,
        slotW,
        cx,
        x,
        bw,
        share: s,
        active: isActive,
        showLabel: shouldShowMonthLabel(i, n, isActive, activeIdx, isNarrow),
        segments,
      };
    });
  });

  showTip(col: { ym: string; cx: number; share: ShareItem }): void {
    const s = col.share;
    const totalSaved = s.income - s.expense;
    const savedPct = s.income > 0 ? Math.round((totalSaved / s.income) * 100) : 0;
    const netLeft = totalSaved - s.savings;
    this.tip.set({
      xPct: (col.cx / this.W()) * 100,
      yPx: this.padT + 10,
      title: fullMonthYear(col.ym),
      lines: [
        `Total saved: ${fmt(totalSaved)} (${savedPct}%)`,
        `Expense: ${fmt(s.expense)} (${Math.round(s.expensePct)}%)`,
        `Set aside: ${fmt(s.savings)} (${Math.round(s.savingsPct)}%)`,
        `Cash left: ${fmt(netLeft)}`,
      ],
    });
  }
}

/* ============================================================
 * 3. Top Categories Stacked Over Months
 * ============================================================ */
@Component({
  selector: 'mm-stacked-bars-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="legend">
      @for (s of seriesLegend(); track s.name) {
        <span><i class="swatch" [style.--swatch]="s.color"></i>{{ s.name }}</span>
      }
    </div>
    <div class="chart-plot relative">
      <svg
        [attr.viewBox]="'0 0 ' + W() + ' ' + H()"
        class="w-full h-auto block select-none"
        role="img"
        aria-label="Spending by category across months"
        (pointerleave)="tip.set(null)"
      >
        @for (t of yTicks(); track t) {
          <line
            [attr.x1]="padL()"
            [attr.x2]="W() - padR"
            [attr.y1]="yOf(t)"
            [attr.y2]="yOf(t)"
            [attr.class]="t === 0 ? 'zero-line' : 'chart-grid'"
            stroke-width="1"
          />
          <text [attr.x]="padL() - 8" [attr.y]="yOf(t) + 4" text-anchor="end" class="tick">{{ fmtShort(t) }}</text>
        }
        @for (col of cols(); track col.ym) {
          @if (col.active) {
            <rect
              [attr.x]="col.slotX + 2"
              [attr.y]="padT - 4"
              [attr.width]="Math.max(0, col.slotW - 4)"
              [attr.height]="plotH() + 8"
              rx="6"
              class="active-col"
            />
          }
          @for (seg of col.segments; track seg.name) {
            <rect
              [attr.x]="col.x"
              [attr.y]="seg.y"
              [attr.width]="col.bw"
              [attr.height]="seg.h"
              [style.fill]="seg.color"
              class="seg-rect"
              rx="2"
            />
          }
          @if (col.showLabel) {
            <text
              [attr.x]="col.cx"
              [attr.y]="H() - 8"
              text-anchor="middle"
              class="tick"
              [class.strong-tick]="col.active"
            >
              {{ col.label }}
            </text>
          }
          <rect
            fill="transparent"
            class="pickable"
            [attr.x]="col.slotX"
            [attr.y]="padT"
            [attr.width]="col.slotW"
            [attr.height]="plotH()"
            (pointerenter)="showTip(col)"
            (pointerdown)="showTip(col)"
            (click)="pickMonth.emit(col.ym)"
          />
        }
      </svg>
      <div
        class="chart-tip absolute z-20 pointer-events-none bg-neutral text-neutral-content text-xs rounded-md px-2.5 py-1.5 shadow-md whitespace-nowrap"
        [hidden]="!tip()"
        [style.left.%]="tip()?.xPct ?? 50"
        [style.top.px]="tip()?.yPx ?? 0"
        [style.transform]="tipTransform(tip()?.xPct ?? 50)"
      >
        <div class="font-semibold">{{ tip()?.title }}</div>
        @for (line of tip()?.lines || []; track $index) {
          <div>{{ line }}</div>
        }
      </div>
    </div>
  `,
})
export class StackedBarsChartComponent {
  readonly months = input.required<string[]>();
  readonly names = input.required<string[]>();
  readonly values = input.required<number[][]>();
  readonly other = input.required<number[]>();
  readonly activeMonth = input<string | null>(null);
  readonly pickMonth = output<string>();

  readonly narrow = useNarrowChart();
  readonly W = computed(() => (this.narrow() ? 360 : 640));
  readonly H = computed(() => (this.narrow() ? 225 : 240));
  readonly padL = computed(() => (this.narrow() ? 46 : 52));
  readonly padR = 10;
  readonly padT = 16;
  readonly padB = 28;
  readonly plotH = computed(() => this.H() - this.padT - this.padB);

  readonly fmtShort = fmtShort;
  readonly tipTransform = tipTransform;
  readonly Math = Math;
  readonly tip = signal<ChartTipState | null>(null);

  readonly seriesLegend = computed(() => {
    const items = this.names().map((name, idx) => ({ name, color: CAT_COLORS[idx % CAT_COLORS.length] }));
    if (this.other().some(v => v > 0)) items.push({ name: 'Other', color: 'var(--mm-c-other)' });
    return items;
  });

  private readonly scale = computed(() => {
    const list = this.months();
    const vals = this.values();
    const oth = this.other();
    const totals = list.map(
      (_, i) => vals.reduce((s, row) => s + Math.max(0, row[i] || 0), 0) + Math.max(0, oth[i] || 0),
    );
    return niceScale(Math.max(1000, ...totals));
  });

  readonly yTicks = computed(() => ticksFor(this.scale().top, this.scale().step));

  yOf(v: number): number {
    return this.padT + this.plotH() * (1 - Math.max(0, v) / this.scale().top);
  }

  readonly cols = computed(() => {
    const list = this.months();
    const ns = this.names();
    const vals = this.values();
    const oth = this.other();
    const active = this.activeMonth();
    const isNarrow = this.narrow();
    const n = Math.max(1, list.length);
    const activeIdx = active ? list.indexOf(active) : -1;
    const plotW = this.W() - this.padL() - this.padR;
    const slotW = plotW / n;
    const bw = Math.min(36, Math.max(12, slotW - (isNarrow && n > 6 ? 7 : 12)));
    const pH = this.plotH();

    return list.map((ym, i) => {
      const slotX = this.padL() + i * slotW;
      const cx = slotX + slotW / 2;
      const x = cx - bw / 2;
      let cursor = this.padT + pH;
      const entries = ns.map((name, idx) => ({
        name,
        cents: vals[idx]?.[i] || 0,
        color: CAT_COLORS[idx % CAT_COLORS.length],
      }));
      if ((oth[i] || 0) !== 0) entries.push({ name: 'Other', cents: oth[i], color: 'var(--mm-c-other)' });
      const segments = entries
        .filter(e => e.cents > 0)
        .map(e => {
          const h = (e.cents / this.scale().top) * pH;
          cursor -= h;
          return { ...e, y: cursor, h };
        });
      const total = entries.reduce((s, e) => s + e.cents, 0);
      const isActive = ym === active;
      return {
        ym,
        label: shortMonth(ym),
        slotX,
        slotW,
        cx,
        x,
        bw,
        topY: cursor,
        total,
        active: isActive,
        showLabel: shouldShowMonthLabel(i, n, isActive, activeIdx, isNarrow),
        entries,
        segments,
      };
    });
  });

  showTip(col: { ym: string; cx: number; topY: number; total: number; entries: Array<{ name: string; cents: number }> }): void {
    const lines = col.entries.filter(e => e.cents > 0).slice(0, 4).map(e => `${e.name}: ${fmt(e.cents)}`);
    lines.push(`Total: ${fmt(col.total)}`);
    this.tip.set({
      xPct: (col.cx / this.W()) * 100,
      yPx: Math.max(this.padT + 10, col.topY),
      title: fullMonthYear(col.ym),
      lines,
    });
  }
}

/* ============================================================
 * 4. Saved Each Month (Diverging Bars)
 * ============================================================ */
@Component({
  selector: 'mm-diverging-bars-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="legend">
      <span><i class="swatch" style="--swatch: var(--mm-savings)"></i>Saved</span>
      <span><i class="swatch" style="--swatch: var(--mm-expense)"></i>Shortfall</span>
    </div>
    <div class="chart-plot relative">
      <svg
        [attr.viewBox]="'0 0 ' + W() + ' ' + H()"
        class="w-full h-auto block select-none"
        role="img"
        aria-label="Monthly surplus or deficit"
        (pointerleave)="tip.set(null)"
      >
        @for (t of yTicks(); track t) {
          <line
            [attr.x1]="padL()"
            [attr.x2]="W() - padR"
            [attr.y1]="yOf(t)"
            [attr.y2]="yOf(t)"
            [attr.class]="t === 0 ? 'zero-line' : 'chart-grid'"
            stroke-width="1"
          />
          <text [attr.x]="padL() - 8" [attr.y]="yOf(t) + 4" text-anchor="end" class="tick">{{ fmtShort(t) }}</text>
        }
        @for (b of bars(); track b.ym) {
          @if (b.active) {
            <rect
              [attr.x]="b.slotX + 2"
              [attr.y]="padT - 4"
              [attr.width]="Math.max(0, b.slotW - 4)"
              [attr.height]="plotH() + 8"
              rx="6"
              class="active-col"
            />
          }
          @if (b.path) {
            <path [attr.d]="b.path" [style.fill]="b.net >= 0 ? 'var(--mm-savings)' : 'var(--mm-expense)'" />
          }
          @if (b.showLabel) {
            <text
              [attr.x]="b.cx"
              [attr.y]="H() - 8"
              text-anchor="middle"
              class="tick"
              [class.strong-tick]="b.active"
            >
              {{ b.label }}
            </text>
          }
          <rect
            fill="transparent"
            class="pickable"
            [attr.x]="b.slotX"
            [attr.y]="padT"
            [attr.width]="b.slotW"
            [attr.height]="plotH()"
            (pointerenter)="showTip(b)"
            (pointerdown)="showTip(b)"
            (click)="pickMonth.emit(b.ym)"
          />
        }
      </svg>
      <div
        class="chart-tip absolute z-20 pointer-events-none bg-neutral text-neutral-content text-xs rounded-md px-2.5 py-1.5 shadow-md whitespace-nowrap"
        [hidden]="!tip()"
        [style.left.%]="tip()?.xPct ?? 50"
        [style.top.px]="tip()?.yPx ?? 0"
        [style.transform]="tipTransform(tip()?.xPct ?? 50)"
      >
        <div class="font-semibold">{{ tip()?.title }}</div>
        @for (line of tip()?.lines || []; track $index) {
          <div>{{ line }}</div>
        }
      </div>
    </div>
  `,
})
export class DivergingBarsChartComponent {
  readonly months = input.required<string[]>();
  readonly nets = input.required<number[]>();
  readonly activeMonth = input<string | null>(null);
  readonly pickMonth = output<string>();

  readonly narrow = useNarrowChart();
  readonly W = computed(() => (this.narrow() ? 360 : 640));
  readonly H = computed(() => (this.narrow() ? 225 : 240));
  readonly padL = computed(() => (this.narrow() ? 48 : 54));
  readonly padR = 10;
  readonly padT = 16;
  readonly padB = 28;
  readonly plotH = computed(() => this.H() - this.padT - this.padB);

  readonly fmtShort = fmtShort;
  readonly tipTransform = tipTransform;
  readonly Math = Math;
  readonly tip = signal<ChartTipState | null>(null);

  private readonly peak = computed(() =>
    niceScale(Math.max(1000, ...this.nets().map(v => Math.abs(v)))).top,
  );

  readonly yTicks = computed(() => {
    const p = this.peak();
    return [-p, -p / 2, 0, p / 2, p].map(v => Math.round(v));
  });

  yOf(v: number): number {
    const p = this.peak();
    const mid = this.padT + this.plotH() / 2;
    return mid - (v / p) * (this.plotH() / 2);
  }

  readonly bars = computed(() => {
    const list = this.months();
    const ns = this.nets();
    const active = this.activeMonth();
    const isNarrow = this.narrow();
    const n = Math.max(1, list.length);
    const activeIdx = active ? list.indexOf(active) : -1;
    const plotW = this.W() - this.padL() - this.padR;
    const slotW = plotW / n;
    const bw = Math.min(34, Math.max(10, slotW - (isNarrow && n > 6 ? 7 : 12)));
    const zeroY = this.yOf(0);

    return list.map((ym, i) => {
      const slotX = this.padL() + i * slotW;
      const cx = slotX + slotW / 2;
      const net = ns[i] || 0;
      const toY = this.yOf(net);
      const isActive = ym === active;
      return {
        ym,
        label: shortMonth(ym),
        slotX,
        slotW,
        cx,
        net,
        toY,
        active: isActive,
        showLabel: shouldShowMonthLabel(i, n, isActive, activeIdx, isNarrow),
        path: net !== 0 ? barPath(cx - bw / 2, zeroY, toY, bw) : '',
      };
    });
  });

  showTip(b: { ym: string; cx: number; net: number; toY: number }): void {
    this.tip.set({
      xPct: (b.cx / this.W()) * 100,
      yPx: Math.min(b.toY, this.yOf(0)),
      title: fullMonthYear(b.ym),
      lines: [b.net >= 0 ? `Total saved: ${fmt(b.net)}` : `Shortfall: ${fmt(-b.net)}`],
    });
  }
}

/* ============================================================
 * 5. Spending Pace Through the Month (Line Chart)
 * ============================================================ */
@Component({
  selector: 'mm-pace-line-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="legend">
      <span><i class="swatch" style="--swatch: var(--mm-expense)"></i>{{ currentLabel() }}</span>
      @if (prevPoints().length) {
        <span><i class="swatch dashed" style="--swatch: color-mix(in oklab, var(--color-base-content) 45%, transparent)"></i>{{ prevLabel() }}</span>
      }
      @if (budgetCents() > 0) {
        <span><i class="swatch dashed" style="--swatch: var(--mm-income)"></i>Monthly budget</span>
      }
    </div>
    <div class="chart-plot relative">
      <svg
        [attr.viewBox]="'0 0 ' + W() + ' ' + H()"
        class="w-full h-auto block select-none"
        role="img"
        aria-label="Cumulative spending pace through the month"
        (pointerleave)="tip.set(null)"
      >
        @for (t of yTicks(); track t) {
          <line
            [attr.x1]="padL()"
            [attr.x2]="W() - padR"
            [attr.y1]="yOf(t)"
            [attr.y2]="yOf(t)"
            [attr.class]="t === 0 ? 'zero-line' : 'chart-grid'"
            stroke-width="1"
          />
          <text [attr.x]="padL() - 8" [attr.y]="yOf(t) + 4" text-anchor="end" class="tick">{{ fmtShort(t) }}</text>
        }
        @if (budgetCents() > 0) {
          <line
            [attr.x1]="padL()"
            [attr.x2]="W() - padR"
            [attr.y1]="yOf(budgetCents())"
            [attr.y2]="yOf(budgetCents())"
            stroke="var(--mm-income)"
            stroke-dasharray="5 4"
            stroke-width="1.5"
          />
        }
        @if (curAreaPath()) {
          <path [attr.d]="curAreaPath()" style="fill: var(--mm-expense)" fill-opacity="0.08" />
        }
        @if (prevPolyline()) {
          <polyline
            fill="none"
            stroke="color-mix(in oklab, var(--color-base-content) 45%, transparent)"
            stroke-width="2"
            stroke-dasharray="4 4"
            [attr.points]="prevPolyline()"
          />
        }
        @if (curPolyline()) {
          <polyline
            fill="none"
            stroke="var(--mm-expense)"
            stroke-width="2.5"
            stroke-linejoin="round"
            stroke-linecap="round"
            [attr.points]="curPolyline()"
          />
          @if (lastPoint(); as lp) {
            <circle [attr.cx]="lp.x" [attr.cy]="lp.y" r="4.5" fill="var(--mm-expense)" class="dot" />
          }
        }
        @for (d of daySlots(); track d.day) {
          <rect
            fill="transparent"
            [attr.x]="d.slotX"
            [attr.y]="padT"
            [attr.width]="d.slotW"
            [attr.height]="plotH()"
            (pointerenter)="showDayTip(d)"
            (pointerdown)="showDayTip(d)"
          />
        }
        @for (dayTick of [1, 8, 15, 22, 29]; track dayTick) {
          <text
            [attr.x]="xOfDay(dayTick)"
            [attr.y]="H() - 8"
            [attr.text-anchor]="dayTick === 1 ? 'start' : dayTick === 29 ? 'end' : 'middle'"
            class="tick"
          >Day {{ dayTick }}</text>
        }
      </svg>
      <div
        class="chart-tip absolute z-20 pointer-events-none bg-neutral text-neutral-content text-xs rounded-md px-2.5 py-1.5 shadow-md whitespace-nowrap"
        [hidden]="!tip()"
        [style.left.%]="tip()?.xPct ?? 50"
        [style.top.px]="tip()?.yPx ?? 0"
        [style.transform]="tipTransform(tip()?.xPct ?? 50)"
      >
        <div class="font-semibold">{{ tip()?.title }}</div>
        @for (line of tip()?.lines || []; track $index) {
          <div>{{ line }}</div>
        }
      </div>
    </div>
  `,
})
export class PaceLineChartComponent {
  readonly current = input.required<number[]>();
  readonly previous = input.required<number[]>();
  readonly currentLabel = input<string>('Selected month');
  readonly prevLabel = input<string>('Previous month');
  readonly budgetCents = input(0);

  readonly narrow = useNarrowChart();
  readonly W = computed(() => (this.narrow() ? 360 : 640));
  readonly H = computed(() => (this.narrow() ? 225 : 240));
  readonly padL = computed(() => (this.narrow() ? 46 : 52));
  readonly padR = 14;
  readonly padT = 16;
  readonly padB = 28;
  readonly plotH = computed(() => this.H() - this.padT - this.padB);

  readonly fmtShort = fmtShort;
  readonly tipTransform = tipTransform;
  readonly tip = signal<ChartTipState | null>(null);

  private readonly scale = computed(() => {
    const peak = Math.max(1000, this.budgetCents(), ...this.current(), ...this.previous());
    return niceScale(peak);
  });

  readonly yTicks = computed(() => ticksFor(this.scale().top, this.scale().step));

  yOf(v: number): number {
    return this.padT + this.plotH() * (1 - Math.max(0, v) / this.scale().top);
  }

  private readonly maxDays = computed(() => Math.max(28, this.current().length, this.previous().length));

  xOfDay(day: number): number {
    const plotW = this.W() - this.padL() - this.padR;
    return this.padL() + ((day - 1) / Math.max(1, this.maxDays() - 1)) * plotW;
  }

  readonly curPoints = computed(() => this.current().map((v, i) => ({ day: i + 1, x: this.xOfDay(i + 1), y: this.yOf(v), val: v })));
  readonly prevPoints = computed(() => this.previous().map((v, i) => ({ day: i + 1, x: this.xOfDay(i + 1), y: this.yOf(v), val: v })));

  readonly curPolyline = computed(() => this.curPoints().map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
  readonly prevPolyline = computed(() => this.prevPoints().map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
  readonly lastPoint = computed(() => this.curPoints()[this.curPoints().length - 1] ?? null);

  readonly curAreaPath = computed(() => {
    const pts = this.curPoints();
    if (pts.length < 2) return '';
    const baseY = this.yOf(0);
    const line = pts.map(p => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    return `M${pts[0].x.toFixed(1)},${baseY.toFixed(1)} ${line} L${pts[pts.length - 1].x.toFixed(1)},${baseY.toFixed(1)} Z`;
  });

  readonly daySlots = computed(() => {
    const n = this.maxDays();
    const plotW = this.W() - this.padL() - this.padR;
    const slotW = plotW / n;
    const cur = this.current();
    const prev = this.previous();
    return Array.from({ length: n }, (_, i) => ({
      day: i + 1,
      x: this.xOfDay(i + 1),
      slotX: this.padL() + i * slotW,
      slotW,
      curVal: cur[i] ?? null,
      prevVal: prev[i] ?? null,
    }));
  });

  showDayTip(d: { day: number; x: number; curVal: number | null; prevVal: number | null }): void {
    const lines: string[] = [];
    if (d.curVal !== null) lines.push(`${this.currentLabel()}: ${fmt(d.curVal)}`);
    if (d.prevVal !== null) lines.push(`${this.prevLabel()}: ${fmt(d.prevVal)}`);
    if (!lines.length) return;
    this.tip.set({
      xPct: (d.x / this.W()) * 100,
      yPx: this.yOf(d.curVal ?? d.prevVal ?? 0),
      title: `Day ${d.day}`,
      lines,
    });
  }
}

/* ============================================================
 * 6. Compact Savings Bars (for .savings-card, no .legend)
 * ============================================================ */
@Component({
  selector: 'mm-savings-bars-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="chart-plot relative">
      <svg
        [attr.viewBox]="'0 0 ' + W() + ' ' + H()"
        class="w-full h-auto block select-none"
        role="img"
        aria-label="Savings set aside by month"
        (pointerleave)="tip.set(null)"
      >
        @for (t of yTicks(); track t) {
          <line
            [attr.x1]="padL()"
            [attr.x2]="W() - padR"
            [attr.y1]="yOf(t)"
            [attr.y2]="yOf(t)"
            [attr.class]="t === 0 ? 'zero-line' : 'chart-grid'"
            stroke-width="1"
          />
          <text [attr.x]="padL() - 8" [attr.y]="yOf(t) + 4" text-anchor="end" class="tick">{{ fmtShort(t) }}</text>
        }
        @for (b of bars(); track b.ym) {
          @if (b.active) {
            <rect
              [attr.x]="b.slotX + 2"
              [attr.y]="padT - 4"
              [attr.width]="Math.max(0, b.slotW - 4)"
              [attr.height]="plotH() + 8"
              rx="6"
              class="active-col"
            />
          }
          @if (b.path) {
            <path [attr.d]="b.path" style="fill: var(--mm-savings)" />
          }
          @if (b.showLabel) {
            <text
              [attr.x]="b.cx"
              [attr.y]="H() - 6"
              text-anchor="middle"
              class="tick"
              [class.strong-tick]="b.active"
            >
              {{ b.label }}
            </text>
          }
          <rect
            fill="transparent"
            class="pickable"
            [attr.x]="b.slotX"
            [attr.y]="padT"
            [attr.width]="b.slotW"
            [attr.height]="plotH()"
            (pointerenter)="showTip(b)"
            (pointerdown)="showTip(b)"
            (click)="pickMonth.emit(b.ym)"
          />
        }
      </svg>
      <div
        class="chart-tip absolute z-20 pointer-events-none bg-neutral text-neutral-content text-xs rounded-md px-2.5 py-1.5 shadow-md whitespace-nowrap"
        [hidden]="!tip()"
        [style.left.%]="tip()?.xPct ?? 50"
        [style.top.px]="tip()?.yPx ?? 0"
        [style.transform]="tipTransform(tip()?.xPct ?? 50)"
      >
        <div class="font-semibold">{{ tip()?.title }}</div>
        @for (line of tip()?.lines || []; track $index) {
          <div>{{ line }}</div>
        }
      </div>
    </div>
  `,
})
export class SavingsBarsChartComponent {
  readonly months = input.required<string[]>();
  readonly values = input.required<number[]>();
  readonly activeMonth = input<string | null>(null);
  readonly pickMonth = output<string>();

  readonly narrow = useNarrowChart();
  readonly W = computed(() => (this.narrow() ? 360 : 640));
  readonly H = computed(() => (this.narrow() ? 160 : 155));
  readonly padL = computed(() => (this.narrow() ? 46 : 48));
  readonly padR = 10;
  readonly padT = 12;
  readonly padB = 24;
  readonly plotH = computed(() => this.H() - this.padT - this.padB);

  readonly fmtShort = fmtShort;
  readonly tipTransform = tipTransform;
  readonly Math = Math;
  readonly tip = signal<ChartTipState | null>(null);

  private readonly scale = computed(() => niceScale(Math.max(1000, ...this.values())));
  readonly yTicks = computed(() => ticksFor(this.scale().top, this.scale().step));

  yOf(v: number): number {
    return this.padT + this.plotH() * (1 - Math.max(0, v) / this.scale().top);
  }

  readonly bars = computed(() => {
    const list = this.months();
    const vals = this.values();
    const active = this.activeMonth();
    const isNarrow = this.narrow();
    const n = Math.max(1, list.length);
    const activeIdx = active ? list.indexOf(active) : -1;
    const plotW = this.W() - this.padL() - this.padR;
    const slotW = plotW / n;
    const bw = Math.min(32, Math.max(8, slotW - (isNarrow && n > 6 ? 7 : 12)));
    const base = this.padT + this.plotH();
    return list.map((ym, i) => {
      const slotX = this.padL() + i * slotW;
      const cx = slotX + slotW / 2;
      const val = vals[i] || 0;
      const toY = this.yOf(val);
      const isActive = ym === active;
      return {
        ym,
        label: shortMonth(ym),
        slotX,
        slotW,
        cx,
        val,
        toY,
        active: isActive,
        showLabel: shouldShowMonthLabel(i, n, isActive, activeIdx, isNarrow),
        path: val > 0 ? barPath(cx - bw / 2, base, toY, bw) : '',
      };
    });
  });

  showTip(b: { ym: string; cx: number; val: number; toY: number }): void {
    this.tip.set({
      xPct: (b.cx / this.W()) * 100,
      yPx: Math.max(this.padT + 8, b.toY),
      title: fullMonthYear(b.ym),
      lines: [`Savings: ${fmt(b.val)}`],
    });
  }
}

/* ============================================================
 * 7. Running Left Over Balance (YTD Area/Line Chart)
 * ============================================================ */
@Component({
  selector: 'mm-running-balance-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="legend">
      <span><i class="swatch" style="--swatch: var(--mm-savings)"></i>YTD total saved</span>
    </div>
    <div class="chart-plot relative">
      <svg
        [attr.viewBox]="'0 0 ' + W() + ' ' + H()"
        class="w-full h-auto block select-none"
        role="img"
        aria-label="Year-to-date running total saved"
        (pointerleave)="tip.set(null)"
      >
        @for (t of yTicks(); track t) {
          <line
            [attr.x1]="padL()"
            [attr.x2]="W() - padR"
            [attr.y1]="yOf(t)"
            [attr.y2]="yOf(t)"
            [attr.class]="t === 0 ? 'zero-line' : 'chart-grid'"
            stroke-width="1"
          />
          <text [attr.x]="padL() - 8" [attr.y]="yOf(t) + 4" text-anchor="end" class="tick">{{ fmtShort(t) }}</text>
        }
        @if (activeCol(); as ac) {
          <rect
            [attr.x]="ac.slotX + 2"
            [attr.y]="padT - 4"
            [attr.width]="Math.max(0, ac.slotW - 4)"
            [attr.height]="plotH() + 8"
            rx="6"
            class="active-col"
          />
        }
        @if (areaPath()) {
          <path [attr.d]="areaPath()" style="fill: var(--mm-savings)" fill-opacity="0.12" />
        }
        @if (polyline()) {
          <polyline
            fill="none"
            stroke="var(--mm-savings)"
            stroke-width="2.5"
            stroke-linejoin="round"
            stroke-linecap="round"
            [attr.points]="polyline()"
          />
        }
        @for (p of plotted(); track p.ym) {
          <circle
            [attr.cx]="p.cx"
            [attr.cy]="p.y"
            [attr.r]="p.ym === activeMonth() ? 5.5 : 3.5"
            [attr.fill]="p.balance >= 0 ? 'var(--mm-savings)' : 'var(--mm-expense)'"
            stroke="var(--color-base-100)"
            stroke-width="1.5"
          />
        }
        @for (m of monthLabels(); track m.label) {
          @if (m.show) {
            <text
              [attr.x]="m.cx"
              [attr.y]="H() - 8"
              text-anchor="middle"
              class="tick"
              [class.strong-tick]="m.active"
            >
              {{ m.label }}
            </text>
          }
        }
        @for (p of plotted(); track p.ym) {
          <rect
            fill="transparent"
            class="pickable"
            [attr.x]="p.slotX"
            [attr.y]="padT"
            [attr.width]="p.slotW"
            [attr.height]="plotH()"
            (pointerenter)="showTip(p)"
            (pointerdown)="showTip(p)"
            (click)="pickMonth.emit(p.ym)"
          />
        }
      </svg>
      <div
        class="chart-tip absolute z-20 pointer-events-none bg-neutral text-neutral-content text-xs rounded-md px-2.5 py-1.5 shadow-md whitespace-nowrap"
        [hidden]="!tip()"
        [style.left.%]="tip()?.xPct ?? 50"
        [style.top.px]="tip()?.yPx ?? 0"
        [style.transform]="tipTransform(tip()?.xPct ?? 50)"
      >
        <div class="font-semibold">{{ tip()?.title }}</div>
        @for (line of tip()?.lines || []; track $index) {
          <div>{{ line }}</div>
        }
      </div>
    </div>
  `,
})
export class RunningBalanceChartComponent {
  readonly points = input.required<RunningTotalSavedPoint[]>();
  readonly activeMonth = input<string | null>(null);
  readonly pickMonth = output<string>();

  readonly narrow = useNarrowChart();
  readonly W = computed(() => (this.narrow() ? 360 : 640));
  readonly H = computed(() => (this.narrow() ? 225 : 240));
  readonly padL = computed(() => (this.narrow() ? 48 : 56));
  readonly padR = 14;
  readonly padT = 16;
  readonly padB = 28;
  readonly plotH = computed(() => this.H() - this.padT - this.padB);

  readonly fmtShort = fmtShort;
  readonly tipTransform = tipTransform;
  readonly Math = Math;
  readonly tip = signal<ChartTipState | null>(null);

  private readonly yRange = computed(() => {
    const balances = this.points().map(p => p.balance);
    const minVal = Math.min(0, ...balances);
    const maxVal = Math.max(0, ...balances);
    if (minVal >= 0) {
      const { step, top } = niceScale(Math.max(1000, maxVal));
      return { yMin: 0, yMax: top, step };
    }
    if (maxVal <= 0) {
      const { step, top } = niceScale(Math.max(1000, -minVal));
      return { yMin: -top, yMax: 0, step };
    }
    const { step } = niceScale(Math.max(1000, maxVal - minVal));
    return {
      yMin: -Math.ceil(-minVal / step) * step,
      yMax: Math.ceil(maxVal / step) * step,
      step,
    };
  });

  readonly yTicks = computed(() => {
    const { yMin, yMax, step } = this.yRange();
    const out: number[] = [];
    for (let v = yMin; v <= yMax + step * 0.01; v += step) out.push(Math.round(v));
    return out;
  });

  yOf(v: number): number {
    const { yMin, yMax } = this.yRange();
    return this.padT + this.plotH() * (1 - (v - yMin) / Math.max(1, yMax - yMin));
  }

  readonly plotted = computed(() => {
    const plotW = this.W() - this.padL() - this.padR;
    const slotW = plotW / 12;
    return this.points().slice(0, 12).map((p, i) => {
      const slotX = this.padL() + i * slotW;
      return {
        ...p,
        slotX,
        slotW,
        cx: slotX + slotW / 2,
        y: this.yOf(p.balance),
      };
    });
  });

  readonly activeCol = computed(() => {
    const active = this.activeMonth();
    if (!active) return null;
    return this.plotted().find(p => p.ym === active) ?? null;
  });

  readonly monthLabels = computed(() => {
    const plotW = this.W() - this.padL() - this.padR;
    const slotW = plotW / 12;
    const pts = this.points();
    const active = this.activeMonth();
    const isNarrow = this.narrow();
    const activeIdx = active ? pts.slice(0, 12).findIndex(p => p.ym === active) : -1;
    return MONTH_NAMES.map((name, i) => {
      const isActive = Boolean(active && pts[i]?.ym === active);
      return {
        label: name.slice(0, 3),
        cx: this.padL() + (i + 0.5) * slotW,
        active: isActive,
        show: shouldShowMonthLabel(i, 12, isActive, activeIdx, isNarrow),
      };
    });
  });

  readonly polyline = computed(() => {
    const pts = this.plotted();
    if (pts.length < 2) return '';
    return pts.map(p => `${p.cx.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  });

  readonly areaPath = computed(() => {
    const pts = this.plotted();
    if (pts.length < 2) return '';
    const zeroY = this.yOf(0);
    const line = pts.map(p => `L${p.cx.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    return `M${pts[0].cx.toFixed(1)},${zeroY.toFixed(1)} ${line} L${pts[pts.length - 1].cx.toFixed(1)},${zeroY.toFixed(1)} Z`;
  });

  showTip(p: { ym: string; cx: number; y: number; monthly: number; balance: number; setAside?: number; leftOver?: number }): void {
    const lines = [
      `YTD total saved: ${fmt(p.balance)}`,
      `This month: ${p.monthly >= 0 ? '+' : ''}${fmt(p.monthly)}`,
    ];
    if (p.setAside) {
      lines.push(`Set aside ${fmt(p.setAside)} · Cash left ${fmt(p.leftOver ?? 0)}`);
    }
    this.tip.set({
      xPct: (p.cx / this.W()) * 100,
      yPx: Math.max(this.padT + 10, p.y),
      title: fullMonthYear(p.ym),
      lines,
    });
  }
}
