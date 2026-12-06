import {
  CLEANING_RESTORE_FALLBACK_MS,
  CleaningRestoreGate,
  type CleaningRestoreScheduler,
  type GatewayShotProgress
} from '../controllers/cleaningRestoreGate';

await run('restores at once when the gateway already closed the cleaning pull', () => {
  const { gate, scheduler, restores } = harness();

  gate.arm(shot('coffee-1', true));
  gate.pullEnded(shot('clean-1', true), false);

  equal(restores(), 1);
  equal(gate.pending, false);
  equal(scheduler.armed(), 0);
});

await run('holds the restore while the gateway is still settling the pull', () => {
  const { gate, scheduler, restores } = harness();

  gate.arm(shot('coffee-1', true));
  gate.pullEnded(shot('clean-1', false), false);

  equal(restores(), 0);
  equal(gate.pending, true);
  equal(scheduler.lastDelay(), CLEANING_RESTORE_FALLBACK_MS);

  gate.observe(shot('clean-1', false));
  equal(restores(), 0);

  gate.observe(shot('clean-1', true));
  equal(restores(), 1);
  equal(gate.pending, false);
  equal(scheduler.armed(), 0);
});

await run('a finished shot from before the cleaning load does not release the restore', () => {
  const { gate, restores } = harness();

  // The feed never reported the cleaning pull, so the log still shows the
  // coffee shot that was already finished when the profile was loaded.
  gate.arm(shot('coffee-1', true));
  gate.pullEnded(shot('coffee-1', true), false);

  equal(restores(), 0);
  equal(gate.pending, true);

  gate.observe(shot('coffee-1', true));
  equal(restores(), 0);
});

await run('a log with no shot id never counts as a closed pull', () => {
  const { gate, restores } = harness();

  gate.arm(shot(null, false));
  gate.pullEnded(shot(null, true), false);

  equal(restores(), 0);
  equal(gate.pending, true);
});

await run('falls back to a timer when the gateway never reports the pull closed', () => {
  const { gate, scheduler, restores } = harness();

  gate.arm(shot(null, false));
  gate.pullEnded(shot('clean-1', false), false);
  equal(restores(), 0);

  scheduler.fire();
  equal(restores(), 1);
  equal(gate.pending, false);

  // The late close must not restore a second time.
  gate.observe(shot('clean-1', true));
  equal(restores(), 1);
});

await run('demo pulls restore at once without waiting for a gateway feed', () => {
  const { gate, scheduler, restores } = harness();

  gate.arm(shot(null, false));
  gate.pullEnded(shot(null, false), true);

  equal(restores(), 1);
  equal(scheduler.armed(), 0);
});

await run('cancel drops a waiting restore and its timer', () => {
  const { gate, scheduler, restores } = harness();

  gate.arm(shot(null, false));
  gate.pullEnded(shot('clean-1', false), false);
  gate.cancel();

  equal(gate.pending, false);
  equal(scheduler.armed(), 0);
  gate.observe(shot('clean-1', true));
  equal(restores(), 0);
});

await run('dispose drops a waiting restore and ignores later pulls', () => {
  const { gate, scheduler, restores } = harness();

  gate.arm(shot(null, false));
  gate.pullEnded(shot('clean-1', false), false);
  gate.dispose();

  equal(gate.pending, false);
  equal(scheduler.armed(), 0);
  gate.pullEnded(shot('clean-2', true), false);
  gate.observe(shot('clean-1', true));
  equal(restores(), 0);
});

await run('each cleaning cycle waits for its own pull', () => {
  const { gate, restores } = harness();

  gate.arm(shot('coffee-1', true));
  gate.pullEnded(shot('clean-1', false), false);
  gate.observe(shot('clean-1', true));
  equal(restores(), 1);

  // Second pull of the wizard: the first pull's finished log is now the baseline.
  gate.arm(shot('clean-1', true));
  gate.pullEnded(shot('clean-1', true), false);
  equal(restores(), 1);
  equal(gate.pending, true);

  gate.observe(shot('clean-2', false));
  equal(restores(), 1);
  gate.observe(shot('clean-2', true));
  equal(restores(), 2);
});

await run('rejects an invalid fallback delay', () => {
  let threw = false;
  try {
    new CleaningRestoreGate({ restore: () => {}, fallbackMs: Number.NaN });
  } catch (error) {
    threw = error instanceof RangeError;
  }
  equal(threw, true);
});

function shot(shotId: string | null, finished: boolean): GatewayShotProgress {
  return { shotId, finished };
}

function harness() {
  let restoreCount = 0;
  const scheduler = fakeScheduler();
  const gate = new CleaningRestoreGate({
    restore: () => {
      restoreCount += 1;
    },
    scheduler
  });
  return { gate, scheduler, restores: () => restoreCount };
}

function fakeScheduler() {
  let nextHandle = 1;
  let lastDelay: number | null = null;
  const timers = new Map<number, () => void>();
  const scheduler: CleaningRestoreScheduler & {
    armed(): number;
    lastDelay(): number | null;
    fire(): void;
  } = {
    schedule(callback, delayMs) {
      const handle = nextHandle++;
      lastDelay = delayMs;
      timers.set(handle, callback);
      return handle;
    },
    cancel(handle) {
      timers.delete(handle as number);
    },
    armed: () => timers.size,
    lastDelay: () => lastDelay,
    fire() {
      const pending = [...timers.entries()];
      timers.clear();
      for (const [, callback] of pending) callback();
    }
  };
  return scheduler;
}

function run(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`ok - ${name}`);
    })
    .catch((error) => {
      console.error(`not ok - ${name}`);
      throw error;
    });
}

function equal<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`Expected ${JSON.stringify(actual)} to equal ${JSON.stringify(expected)}`);
  }
}
