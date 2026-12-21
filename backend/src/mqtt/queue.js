/**
 * Run tasks one at a time per key, in the order they were added. Tasks for
 * different keys run in parallel. A task that throws or rejects does not stop
 * the tasks queued after it (its error goes to onError), and a key is dropped
 * from the map as soon as its last task settles, so memory does not grow with
 * the number of keys ever seen.
 */
export function createKeyedQueue({ onError = () => {} } = {}) {
  const tails = new Map();

  function push(key, task) {
    const previous = tails.get(key) ?? Promise.resolve();
    const current = previous.then(async () => {
      try {
        await task();
      } catch (error) {
        onError(error, key);
      }
    });
    tails.set(key, current);
    void current.then(() => {
      if (tails.get(key) === current) {
        tails.delete(key);
      }
    });
    return current;
  }

  return {
    push,
    /** Number of keys that still have queued or running tasks. */
    get size() {
      return tails.size;
    },
    /** Resolves once every task queued so far has settled. */
    async idle() {
      while (tails.size > 0) {
        await Promise.all([...tails.values()]);
      }
    },
  };
}
