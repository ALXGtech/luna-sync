// Bounded LRU cache for prefetched camera photo previews.
// Transfers single-owner release responsibility on take() so streamed leases
// are never double-released or aborted during navigation handoff.
export function createPhotoPrefetchCache({ maxEntries = 2, releaseEntry = () => {} } = {}) {
  const limit = Math.max(0, maxEntries);
  const stored = new Map();
  const inFlight = new Map();
  let generation = 0;

  return {
    has(key) {
      return Boolean(key) && (stored.has(key) || inFlight.has(key));
    },

    schedule(key, loader, isActive = () => true) {
      if (!key || !isActive() || stored.has(key) || inFlight.has(key)) {
        return Promise.resolve(false);
      }
      const gen = generation;
      const controller = new AbortController();
      const promise = Promise.resolve().then(() => loader(controller.signal));
      const rec = { controller, promise, taken: false };
      inFlight.set(key, rec);

      return promise.then(
        value => {
          if (inFlight.get(key) === rec) inFlight.delete(key);
          if (rec.taken) return false;
          if (gen !== generation || controller.signal.aborted || !isActive() || limit <= 0) {
            releaseEntry(value);
            return false;
          }
          if (stored.has(key)) {
            const prev = stored.get(key);
            stored.delete(key);
            releaseEntry(prev);
          }
          while (stored.size >= limit) {
            const oldestKey = stored.keys().next().value;
            const oldestValue = stored.get(oldestKey);
            stored.delete(oldestKey);
            releaseEntry(oldestValue);
          }
          stored.set(key, value);
          return true;
        },
        () => {
          if (inFlight.get(key) === rec) inFlight.delete(key);
          return false;
        },
      );
    },

    take(key) {
      if (stored.has(key)) {
        const value = stored.get(key);
        stored.delete(key);
        return { hit: true, value };
      }
      if (inFlight.has(key)) {
        const rec = inFlight.get(key);
        rec.taken = true;
        inFlight.delete(key);
        return { hit: true, promise: rec.promise };
      }
      return { hit: false };
    },

    clear() {
      generation += 1;
      const pending = [...inFlight.values()];
      inFlight.clear();
      for (const rec of pending) rec.controller.abort();
      const entries = [...stored.values()];
      stored.clear();
      for (const value of entries) releaseEntry(value);
    },

    size() {
      return stored.size;
    },
  };
}
