// CSS handles the cover choreography. Short, interruptible interactions use
// Web Animations so rapid taps never queue navigation or stale image updates.
const effects = new Set<Animation>();

function play(element: Element, frames: Keyframe[], duration: number, delay = 0) {
  if (document.documentElement.dataset.motion !== 'on' || !element.animate) return;
  for (const effect of element.getAnimations()) {
    if (effects.has(effect)) effect.cancel();
  }
  const effect = element.animate(frames, {
    duration,
    delay,
    easing: 'cubic-bezier(.2,.75,.28,1)',
    fill: 'backwards',
  });
  effects.add(effect);
  effect.onfinish = effect.oncancel = () => effects.delete(effect);
}

function showPrint(print: Element, index: number, list: boolean) {
  const tilt = index % 2 ? 2 : -2;
  play(
    print,
    [
      {
        opacity: 0.7,
        transform: list ? 'translateX(-16px)' : `translateY(14px) rotate(${tilt}deg) scale(.95)`,
      },
      {
        opacity: 1,
        transform: list ? 'translateX(2px)' : 'translateY(-3px) scale(1.005)',
        offset: 0.72,
      },
      { opacity: 1, transform: 'none' },
    ],
    list ? 280 : 410,
    Math.min(index, 4) * 55,
  );
}

export function rearrange(gallery: HTMLElement) {
  const list = gallery.dataset.layout === 'list';
  const visible = [...gallery.querySelectorAll(list ? 'a' : '.preview')].filter((item) => {
    const rect = item.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < innerHeight;
  });
  visible.forEach((item, i) => showPrint(item, i, list));
}

export function showArtwork(image: HTMLImageElement, title: HTMLElement, direction: number) {
  // Use the print width so the incoming edge stays inside narrow viewports.
  const start = direction
    ? `translateX(${direction * 3}%) scale(.95)`
    : 'scale(.91) rotate(-1.5deg)';
  play(
    image,
    [
      { opacity: 0.45, transform: start },
      { opacity: 1, transform: 'none' },
    ],
    direction ? 230 : 315,
  );
  play(
    title,
    [
      { opacity: 0.4, transform: 'translateY(7px)' },
      { opacity: 1, transform: 'none' },
    ],
    230,
  );
}

export function enableMotion() {
  const root = document.documentElement;
  const toggle = document.querySelector<HTMLButtonElement>('#motion-toggle')!;
  const cover = document.querySelector<HTMLElement>('.cover')!;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const key = 'gougou:motion';
  let paused = false;
  try {
    paused = localStorage.getItem(key) === 'off';
  } catch {
    /* A private browser can still use the switch for this visit. */
  }

  function sync() {
    const off = paused || reduced.matches;
    root.dataset.motion = off ? 'off' : 'on';
    toggle.hidden = reduced.matches;
    toggle.setAttribute('aria-pressed', String(paused));
    toggle.title = paused ? '開啟動畫' : '關閉動畫';
    if (off) for (const effect of effects) effect.cancel();
  }

  toggle.addEventListener('click', () => {
    paused = !paused;
    sync();
    try {
      localStorage.setItem(key, paused ? 'off' : 'on');
    } catch {
      /* Storage is optional. */
    }
  });
  reduced.addEventListener('change', sync);
  sync();

  if (!('IntersectionObserver' in window)) return;
  let inFrame = true;
  function updateCover() {
    cover.toggleAttribute('data-resting', !inFrame || document.hidden);
  }
  document.addEventListener('visibilitychange', updateCover);
  // At #works, subpixel rounding can leave a fraction of the wave in view.
  const threshold = 0.02;
  new IntersectionObserver(
    ([entry]) => {
      inFrame = entry.intersectionRatio >= threshold;
      updateCover();
    },
    { threshold },
  ).observe(cover);

  // The prints are always readable, even before observation or without JS.
  const observer = new IntersectionObserver(
    (entries) => {
      const entering = entries.filter((entry) => entry.isIntersecting);
      entering.forEach(({ target }, i) => {
        observer.unobserve(target);
        const list = !!target.closest('[data-layout="list"]');
        if (!list) showPrint(target, i, false);
      });
    },
    { threshold: 0.05 },
  );
  document.querySelectorAll('#gallery .preview').forEach((print) => observer.observe(print));
}
