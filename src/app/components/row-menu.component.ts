import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, input, signal, viewChild } from '@angular/core';

/** One button that opens a row's actions. Put the action buttons inside it; choosing one closes the menu. */
@Component({
  selector: 'mm-row-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:click)': 'closeFromOutside($event)',
    '(keydown.escape)': 'closeAndRefocus()',
  },
  template: `
    <button
      type="button"
      class="btn btn-ghost btn-sm btn-square"
      [attr.aria-label]="label()"
      [attr.aria-expanded]="open()"
      (click)="open.set(!open())"
    >
      <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
        <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
      </svg>
    </button>
    @if (open()) {
      <div #menu class="row-menu" (click)="open.set(false)"><ng-content /></div>
    }
  `,
})
export class RowMenuComponent {
  readonly label = input.required<string>();
  readonly open = signal(false);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');

  constructor() {
    // A menu opened low on the screen would sit behind the bottom tabs, so bring it into view.
    effect(() => this.menu()?.nativeElement.scrollIntoView({ block: 'nearest' }));
  }

  closeFromOutside(e: Event): void {
    if (this.open() && !e.composedPath().includes(this.host.nativeElement)) this.open.set(false);
  }

  closeAndRefocus(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.host.nativeElement.querySelector('button')?.focus();
  }
}
