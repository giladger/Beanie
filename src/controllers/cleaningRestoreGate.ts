import type { ShotDecisionLog } from '../domain/shotDecisions';

/**
 * Longest the recipe restore waits for the gateway to close a cleaning pull.
 * The gateway's own yield-settle backstop is 4 s after its stop decision; this
 * only has to outlast it when the shotState feed is missing or disconnected.
 */
export const CLEANING_RESTORE_FALLBACK_MS = 6000;

export interface CleaningRestoreScheduler {
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(handle: unknown): void;
}

export interface CleaningRestoreGateOptions {
  /** Put the user's recipe back on the machine. */
  restore(): void;
  scheduler?: CleaningRestoreScheduler;
  fallbackMs?: number;
}

/** The shotState log fields that say whether the gateway closed a given shot. */
export type GatewayShotProgress = Pick<ShotDecisionLog, 'shotId' | 'finished'>;

const browserScheduler: CleaningRestoreScheduler = {
  schedule: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  cancel: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>)
};

/**
 * Holds the post-cleaning recipe restore until the gateway has closed the pull.
 *
 * The gateway decides whether a pull was cleaning, and which workflow its
 * record carries, when its shot lifecycle reaches `finished` rather than at
 * shot start. With weight on the scale that trails the pour's end by the
 * yield-settle window, so a recipe written back the moment the pour ends is the
 * workflow the gateway sees, and the cleaning pull is saved as a coffee shot.
 */
export class CleaningRestoreGate {
  private readonly restore: () => void;
  private readonly scheduler: CleaningRestoreScheduler;
  private readonly fallbackMs: number;
  private armedShotId: string | null = null;
  private timerHandle: unknown;
  private waiting = false;
  private disposed = false;

  constructor(options: CleaningRestoreGateOptions) {
    const fallbackMs = options.fallbackMs ?? CLEANING_RESTORE_FALLBACK_MS;
    if (!Number.isFinite(fallbackMs) || fallbackMs < 0) {
      throw new RangeError('Cleaning restore fallback must be a finite non-negative number');
    }
    this.restore = options.restore;
    this.scheduler = options.scheduler ?? browserScheduler;
    this.fallbackMs = fallbackMs;
  }

  /** A restore is owed but the gateway has not closed the pull yet. */
  get pending(): boolean {
    return this.waiting;
  }

  /**
   * The cleaning profile is about to be loaded. Remember the last shot the
   * gateway minted so only a later one counts as this cycle's pull.
   */
  arm(shot: GatewayShotProgress): void {
    if (this.disposed) return;
    this.armedShotId = shot.shotId;
  }

  /** A tracked cleaning pull ended: restore now if the gateway already closed it. */
  pullEnded(shot: GatewayShotProgress, demo: boolean): void {
    if (this.disposed) return;
    this.clear();
    if (demo || this.closed(shot)) {
      this.restore();
      return;
    }
    this.waiting = true;
    this.timerHandle = this.scheduler.schedule(() => this.release(), this.fallbackMs);
  }

  /** Fold in the latest shotState log; releases a waiting restore once the pull is closed. */
  observe(shot: GatewayShotProgress): void {
    if (this.waiting && this.closed(shot)) this.release();
  }

  /** Drop a waiting restore without running it. */
  cancel(): void {
    this.clear();
  }

  dispose(): void {
    this.clear();
    this.disposed = true;
  }

  private closed(shot: GatewayShotProgress): boolean {
    return shot.finished && shot.shotId != null && shot.shotId !== this.armedShotId;
  }

  private release(): void {
    if (!this.waiting) return;
    this.clear();
    this.restore();
  }

  private clear(): void {
    if (!this.waiting) return;
    this.waiting = false;
    this.scheduler.cancel(this.timerHandle);
    this.timerHandle = undefined;
  }
}
