export function bindWindowsTransport(previous, toggle, next) {
  const webview = window.chrome?.webview;
  if (!webview) return;

  const controls = new Map([['previous', previous], ['toggle', toggle], ['next', next]]);
  webview.addEventListener('message', ({ data }) => controls.get(data)?.click());

  let lastState;
  const publish = () => {
    const state = {
      previous: !previous.disabled,
      toggle: !toggle.disabled,
      next: !next.disabled,
      playing: toggle.getAttribute('aria-label') === 'Pause',
    };
    const serialized = JSON.stringify(state);
    if (serialized !== lastState) {
      webview.postMessage(state);
      lastState = serialized;
    }
  };
  const observer = new MutationObserver(publish);
  for (const button of controls.values()) {
    observer.observe(button, { attributeFilter: ['disabled', 'aria-label'] });
  }
  publish();
}
