export function withTimeout(signal, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  if (AbortSignal.any) return AbortSignal.any([signal, timeout]);
  if (signal.aborted) return signal;
  const combined = new AbortController();
  for (const source of [signal, timeout]) {
    source.addEventListener('abort', () => combined.abort(source.reason), {
      once: true, signal: combined.signal
    });
  }
  return combined.signal;
}

export function waitForAbortable(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
