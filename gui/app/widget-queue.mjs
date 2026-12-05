const moveKinds = new Set(['detach', 'attach']);
const overtakingKinds = new Set(['version', 'detach', 'attach', 'start']);

export function createLine() {
  const queued = [];
  let running = null;
  let ended = false;

  async function pump() {
    while (!running && queued.length) {
      const operation = queued.shift();
      running = operation;
      const op = {
        get live() { return running === operation; },
        wait(promise) {
          // A late address can settle its source promise after the line has moved on.
          return new Promise((resolve, reject) => {
            function settle(deliver, value) {
              if (operation.interrupt === interrupt) operation.interrupt = null;
              deliver(value);
            }
            const interrupt = () => settle(resolve);
            operation.interrupt = interrupt;
            Promise.resolve(promise).then(
              value => settle(resolve, value),
              error => settle(reject, error),
            );
          });
        },
      };

      try {
        const result = operation.run(op);
        if (typeof result?.then === 'function') await result;
      } catch { /* A failed operation still gives the next one its turn. */ }

      if (running !== operation) return;
      running = null;
      operation.settle();
    }
  }

  function push(kind, run) {
    if (ended) return Promise.resolve();
    if (moveKinds.has(kind)) {
      // Keep the last requested position when moves alternate.
      const last = queued.findLast(operation => moveKinds.has(operation.kind)) ?? running;
      if (last?.kind === kind) return last.done;
    }
    if (kind === 'version' || kind === 'access' || kind === 'dialog') {
      const index = queued.findIndex(operation => operation.kind === kind);
      if (index !== -1) {
        // The newer request takes its turn in arrival order.
        const [replaced] = queued.splice(index, 1);
        replaced.settle();
      }
    }

    const operation = { kind, run, interrupt: null };
    operation.done = new Promise(resolve => { operation.settle = resolve; });
    queued.push(operation);

    if (running?.interrupt && running.kind !== 'detach' && overtakingKinds.has(kind)) {
      const overtaken = running;
      running = null;
      overtaken.interrupt();
      overtaken.settle();
    }
    pump();
    return operation.done;
  }

  function has(kind) {
    return (running !== null && running.kind === kind) || queued.some(operation => operation.kind === kind);
  }

  function end() {
    ended = true;
    // Release the callers while the running operation reaches its next answer.
    for (const operation of queued.splice(0)) operation.settle();
    const operation = running;
    running = null;
    operation?.settle();
  }

  return { push, has, end };
}
