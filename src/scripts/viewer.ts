// The same controls work inside the homepage dialog and on a direct artwork link.
export function enableViewerKeys() {
  const box = document.querySelector<HTMLElement>('.lightbox')!;
  const modal = box.closest('dialog');
  const previous = box.querySelector<HTMLAnchorElement>('[data-step="-1"]');
  const next = box.querySelector<HTMLAnchorElement>('[data-step="1"]');
  const close = box.querySelector<HTMLAnchorElement>('.close')!;

  document.addEventListener('keydown', (event) => {
    if ((modal && !modal.open) || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape' && !modal) close.click();
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    (event.key === 'ArrowRight' ? next : previous)?.click();
  });

  let swipe: Touch | undefined;
  box.addEventListener(
    'touchstart',
    (event) => {
      swipe = event.touches.length === 1 ? event.touches[0] : undefined;
    },
    { passive: true },
  );
  box.addEventListener('touchcancel', () => {
    swipe = undefined;
  });
  box.addEventListener(
    'touchend',
    (event) => {
      if (!swipe || (window.visualViewport?.scale ?? 1) > 1) return;
      const dx = event.changedTouches[0].clientX - swipe.clientX;
      const dy = event.changedTouches[0].clientY - swipe.clientY;
      swipe = undefined;
      if (Math.abs(dx) > 48 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
        (dx < 0 ? next : previous)?.click();
      }
    },
    { passive: true },
  );
}
