/** A task queue that runs at most `max` tasks at a time, in the order they were added. */
export interface Limiter {
  /** Queue a task; it starts once fewer than `max` are running. A failed task still frees its slot. */
  run: (task: () => Promise<unknown> | void) => void;
}

export function createLimiter(max: number): Limiter {
  let active = 0;
  const pending: (() => Promise<unknown> | void)[] = [];
  const pump = (): void => {
    while (active < max && pending.length > 0) {
      const task = pending.shift() as () => Promise<unknown> | void;
      active++;
      let result: Promise<unknown> | void;
      try {
        result = task();
      } catch {
        result = undefined;
      }
      void Promise.resolve(result)
        .catch(() => undefined)
        .finally(() => {
          active--;
          pump();
        });
    }
  };
  return {
    run: (task) => {
      pending.push(task);
      pump();
    },
  };
}
