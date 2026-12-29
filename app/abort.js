export function withTimeout(signal, milliseconds) {
  return combineSignals(signal, AbortSignal.timeout(milliseconds));
}

export function combineSignals(...signals) {
  if (AbortSignal.any) return AbortSignal.any(signals);
  const aborted = signals.find(signal => signal.aborted);
  if (aborted) return aborted;
  const combined = new AbortController();
  for (const source of signals) {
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
