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
