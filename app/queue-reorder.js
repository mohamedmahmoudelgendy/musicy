const CARD = '.queue-item[data-queue-uid]';
const HANDLE = '[data-queue-handle]';
const INTERACTIVE = 'button, a, input, select, textarea, [contenteditable], [role="button"]';
const TOUCH_DELAY = 350;
const SLOP = 8;
const EDGE = 52;
const controllers = new WeakMap();

export function insertionIndex(centers, y) {
  return centers.filter(center => center < y).length;
}

export function queueMoveOnDrop({ original, current, uid, destination, inside }) {
  if (!inside || !Number.isInteger(destination) || destination < 0 || destination >= current.length) return null;
  if (original.length !== current.length || original.some((entry, index) => entry !== current[index])) return null;
  const from = current.indexOf(uid);
  return from >= 0 && from !== destination ? { from, to: destination } : null;
}

function scrollParent(list) {
  for (let node = list; node; node = node.parentElement) {
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)
      && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement;
}

function visibleBounds(node, playerBar) {
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop || 0;
  const left = viewport?.offsetLeft || 0;
  const rect = node.getBoundingClientRect();
  const bottom = Math.min(rect.bottom, top + (viewport?.height || window.innerHeight));
  const playerTop = playerBar?.getBoundingClientRect().top;
  return {
    left: Math.max(left, rect.left),
    right: Math.min(rect.right, left + (viewport?.width || window.innerWidth)),
    top: Math.max(top, rect.top),
    bottom: playerBar?.offsetHeight ? Math.min(bottom, playerTop) : bottom
  };
}

export function cancelQueueReorder(list) {
  controllers.get(list)?.cancel();
}

export function bindQueueReorder(list, { readOrder, move, playerBar }) {
  if (controllers.has(list)) return;
  let gesture;
  let suppressClick;
  let suppressContext;

  function finish(blockClick = true) {
    const drag = gesture;
    if (!drag) return;
    gesture = undefined;
    clearTimeout(drag.timer);
    cancelAnimationFrame(drag.frame);
    if (blockClick && (drag.preview || drag.moved)) {
      suppressClick = { id: drag.id, type: drag.type };
    }
    drag.card.classList.remove('queue-drag-source');
    drag.preview?.remove();
    drag.line?.remove();
    if (drag.capture.hasPointerCapture(drag.id)) drag.capture.releasePointerCapture(drag.id);
  }

  function measure(drag) {
    const cards = [...list.children].filter(card => card.matches(CARD) && card !== drag.card);
    const boxes = cards.map(card => card.getBoundingClientRect());
    drag.destination = insertionIndex(boxes.map(box => (box.top + box.bottom) / 2), drag.y);
    const before = boxes[drag.destination - 1];
    const after = boxes[drag.destination];
    const marker = before && after ? (before.bottom + after.top) / 2 : (after?.top ?? before?.bottom);
    if (marker === undefined) return;
    const bounds = visibleBounds(drag.scroller, playerBar);
    drag.line.hidden = marker < bounds.top || marker > bounds.bottom;
    const box = (after || before);
    Object.assign(drag.line.style, {
      left: box.left + 'px',
      width: box.width + 'px',
      top: marker + 'px'
    });
  }

  function frame() {
    const drag = gesture;
    if (!drag?.preview) return;
    if (!drag.card.isConnected || !list.getClientRects().length) {
      finish();
      return;
    }
    const bounds = visibleBounds(drag.scroller, playerBar);
    const box = list.getBoundingClientRect();
    if (drag.x >= box.left && drag.x <= box.right && drag.y >= bounds.top && drag.y <= bounds.bottom) {
      const edge = Math.min(EDGE, (bounds.bottom - bounds.top) / 3);
      const towardTop = Math.max(0, edge - (drag.y - bounds.top));
      const towardBottom = Math.max(0, edge - (bounds.bottom - drag.y));
      drag.scroller.scrollTop += 0.42 * (towardBottom - towardTop);
    }
    measure(drag);
    drag.preview.style.transform = 'translate3d(' + (drag.x - drag.offsetX) + 'px,' + (drag.y - drag.offsetY) + 'px,0)';
    drag.frame = requestAnimationFrame(frame);
  }

  function startDrag(drag) {
    if (!drag.card.isConnected || !list.getClientRects().length) {
      finish();
      return;
    }
    const box = drag.card.getBoundingClientRect();
    const preview = drag.card.cloneNode(true);
    for (const node of [preview, ...preview.querySelectorAll('*')]) {
      node.removeAttribute('id');
      for (const attribute of [...node.attributes]) {
        if (attribute.name.startsWith('data-')) node.removeAttribute(attribute.name);
      }
    }
    preview.classList.add('queue-drag-preview');
    preview.setAttribute('aria-hidden', 'true');
    preview.inert = true;
    preview.style.width = box.width + 'px';
    const line = document.createElement('div');
    line.className = 'queue-drop-line';
    line.setAttribute('aria-hidden', 'true');
    drag.preview = preview;
    drag.line = line;
    drag.scroller = scrollParent(list);
    drag.trailingPadding = drag.scroller === list ? 0 : Number.parseFloat(getComputedStyle(drag.scroller).paddingBottom) || 0;
    drag.offsetX = Math.max(0, Math.min(box.width, drag.startX - box.left));
    drag.offsetY = Math.max(0, Math.min(box.height, drag.startY - box.top));
    drag.card.classList.add('queue-drag-source');
    document.body.append(preview, line);
    frame();
  }

  list.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = undefined;
    suppressContext = undefined;
    if (gesture) return;
    const card = event.target.closest(CARD);
    const handle = event.target.closest(HANDLE);
    if (!card || (!handle && event.target.closest(INTERACTIVE))) return;
    const original = readOrder();
    if (original.length < 2) return;
    const capture = handle || card;
    const drag = {
      card, capture, uid: card.dataset.queueUid, original, id: event.pointerId, type: event.pointerType,
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY
    };
    gesture = drag;
    capture.setPointerCapture(drag.id);
    if (drag.type !== 'mouse') {
      suppressContext = drag.id;
      drag.timer = setTimeout(() => startDrag(drag), TOUCH_DELAY);
    }
  });

  list.addEventListener('pointermove', event => {
    const drag = gesture;
    if (!drag || drag.id !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.preview || Math.hypot(drag.x - drag.startX, drag.y - drag.startY) <= SLOP) return;
    drag.moved = true;
    if (drag.type === 'mouse') startDrag(drag);
    else finish();
  });

  // Noninteractive card space keeps native scrolling until the hold has completed.
  list.addEventListener('touchmove', event => {
    if (gesture?.preview && event.cancelable) event.preventDefault();
  }, { passive: false });

  list.addEventListener('pointerup', event => {
    const drag = gesture;
    if (!drag || drag.id !== event.pointerId) return;
    let drop;
    if (drag.preview) {
      drag.y = event.clientY;
      measure(drag);
      const box = list.getBoundingClientRect();
      const bounds = visibleBounds(drag.scroller, playerBar);
      const inside = event.clientX >= Math.max(box.left, bounds.left)
        && event.clientX <= Math.min(box.right, bounds.right)
        && drag.y >= Math.max(box.top, bounds.top)
        && drag.y <= Math.min(box.bottom + drag.trailingPadding, bounds.bottom);
      drop = queueMoveOnDrop({
        original: drag.original, current: readOrder(), uid: drag.uid, destination: drag.destination, inside
      });
    }
    finish();
    if (drop) move(drop.from, drop.to, drag.uid);
  });

  for (const type of ['pointercancel', 'lostpointercapture']) {
    list.addEventListener(type, event => {
      if (gesture?.id === event.pointerId) finish();
    });
  }
  list.addEventListener('contextmenu', event => {
    if (suppressContext === undefined || event.button === 2 && event.pointerType !== 'touch'
      || event.clientX === 0 && event.clientY === 0) return;
    if (!event.target.closest(CARD)) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  list.addEventListener('click', event => {
    if (!suppressClick || event.detail === 0) return;
    if (event.pointerType && (suppressClick.id !== event.pointerId || suppressClick.type !== event.pointerType)) return;
    suppressClick = undefined;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && gesture) {
      event.preventDefault();
      finish();
    }
  }, true);
  window.addEventListener('blur', () => finish());
  window.addEventListener('pagehide', () => finish());
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); });
  controllers.set(list, { cancel: finish });
}
