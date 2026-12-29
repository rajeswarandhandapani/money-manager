import { ChangeDetectionStrategy, Component, DestroyRef, afterNextRender, effect, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationStart, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { DialogsComponent } from './components/dialogs.component';
import { LockScreenComponent } from './components/lock-screen.component';
import { AppShellComponent, type KitNavItem } from './kit/app-shell.component';
import { CloudSyncService } from './kit/cloud-sync.service';
import { LockService } from './services/lock.service';
import { MoneyStateService } from './services/money-state.service';

const NAV_ITEMS: KitNavItem[] = [
  { label: 'Overview', path: '/', icon: 'overview', exact: true },
  { label: 'Transactions', path: '/tx', icon: 'list' },
  { label: 'Import', path: '/import', icon: 'import' },
  { label: 'Categories', path: '/categories', icon: 'tag' },
  { label: 'Settings', path: '/data', icon: 'settings' },
];

@Component({
  selector: 'app-root',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppShellComponent, RouterOutlet, LockScreenComponent, DialogsComponent],
  template: `
    @if (lock.locked()) {
      <mm-lock-screen (unlocked)="onUnlocked()" />
    }
    <kit-app-shell brand="Money Manager" [navItems]="navItems" [requireAuth]="!lock.locked()">
      @if (!lock.locked()) {
        <router-outlet />
      }
    </kit-app-shell>
    @if (!lock.locked() && sync.signedIn() && sync.status() !== 'locked') {
      <div class="drop-veil" aria-hidden="true">Drop bank CSV or .xlsx files to import</div>
      <mm-dialogs />
    }
  `,
})
export class App {
  readonly lock = inject(LockService);
  readonly sync = inject(CloudSyncService);
  private readonly state = inject(MoneyStateService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  readonly navItems = NAV_ITEMS;
  private dragDepth = 0;

  constructor() {
    this.router.events
      .pipe(
        filter((e): e is NavigationStart => e instanceof NavigationStart),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(ev => {
        this.state.revertDrafts();
        if (this.router.url.startsWith('/tx') && !ev.url.startsWith('/tx')) {
          this.state.filter.set({});
        }
      });

    effect(() => {
      if (
        !this.lock.locked() &&
        this.sync.signedIn() &&
        this.sync.status() !== 'locked' &&
        this.sync.status() !== 'syncing' &&
        this.state.loaded() &&
        !this.state.tx().length &&
        !this.state.pending() &&
        this.router.url === '/'
      ) {
        void this.router.navigateByUrl('/import');
      }
    });

    afterNextRender(() => {
      this.bindGlobalDrop();
    });
  }

  async onUnlocked(): Promise<void> {
    if (!this.state.loaded()) {
      await this.state.loadAll();
    }
    if (
      this.sync.signedIn() &&
      this.sync.status() !== 'locked' &&
      !this.state.tx().length &&
      this.router.url === '/'
    ) {
      void this.router.navigateByUrl('/import');
    }
  }

  private canDrop(): boolean {
    return !this.lock.locked() && this.sync.signedIn() && this.sync.status() !== 'locked';
  }

  private bindGlobalDrop(): void {
    if (typeof window === 'undefined') return;
    const setDragging = (on: boolean) => document.body.classList.toggle('dragging', on);

    const onDragEnter = (e: DragEvent) => {
      if (!this.canDrop()) return;
      if (!e.dataTransfer?.types?.includes('Files')) return;
      this.dragDepth++;
      setDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!this.canDrop()) return;
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    };
    const onDragLeave = () => {
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      this.dragDepth = 0;
      setDragging(false);
      if (!this.canDrop()) return;
      const files = e.dataTransfer?.files;
      if (files?.length) {
        e.preventDefault();
        void this.state.addFiles(files);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      setDragging(false);
    });
  }
}
