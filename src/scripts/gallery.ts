import { rearrange, showArtwork } from './motion';
import { site } from '../data/site';

function isPlainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function enableGallery() {
  const gallery = document.querySelector<HTMLElement>('#gallery')!;
  const views = document.querySelector<HTMLElement>('.views')!;
  const modes = [...views.querySelectorAll<HTMLButtonElement>('button')];
  for (const mode of modes) {
    mode.addEventListener('click', () => {
      if (gallery.dataset.layout === mode.dataset.mode) return;
      gallery.dataset.layout = mode.dataset.mode;
      rearrange(gallery);
      for (const button of modes) button.setAttribute('aria-pressed', String(mode === button));
    });
  }
  views.hidden = false;

  const viewer = document.querySelector<HTMLDialogElement>('#viewer')!;
  if (!viewer.showModal) return;

  const panels = [
    { link: '#meet', dialog: '#about', title: '關於勾勾' },
    { link: '#commission-link', dialog: '#commission', title: '插畫委託' },
  ].map(({ link, dialog, title }) => ({
    link: document.querySelector<HTMLAnchorElement>(link)!,
    dialog: document.querySelector<HTMLDialogElement>(dialog)!,
    title,
  }));
  const art = [...document.querySelectorAll<HTMLAnchorElement>('#gallery a')];
  const title = viewer.querySelector<HTMLElement>('#view-title')!;
  const image = viewer.querySelector<HTMLImageElement>('#full')!;
  const number = viewer.querySelector<HTMLElement>('#number')!;
  const description = viewer.querySelector<HTMLElement>('#description')!;
  const steps = [...viewer.querySelectorAll<HTMLAnchorElement>('[data-step]')];
  const initialTitle = document.title;

  function renderLocation(direction = 0) {
    const index = art.findIndex((item) => item.pathname === location.pathname);
    const active = panels.find((panel) => panel.link.pathname === location.pathname);
    if (index < 0) viewer.close();
    for (const panel of panels) {
      if (panel !== active) panel.dialog.close();
    }

    if (active) {
      document.title = active.title + '｜' + site.name;
      if (!active.dialog.open) active.dialog.showModal();
    } else if (index >= 0) {
      const target = art[index];
      const alt = target.querySelector('img')!.alt;
      title.textContent = target.dataset.title!;
      image.src = target.dataset.full!;
      image.alt = alt;
      number.textContent = `${index + 1} / ${art.length}`;
      description.textContent = '，' + alt;
      document.title = target.dataset.title + '｜' + site.name;
      for (const step of steps) {
        const offset = Number(step.dataset.step);
        step.href = art[(index + offset + art.length) % art.length].href;
      }
      if (!viewer.open) viewer.showModal();
      showArtwork(image, title, direction);
    } else {
      document.title = initialTitle;
    }
  }

  // One history entry per viewing session. Moving between works updates the
  // shareable URL without making the visitor back through every picture.
  const links = [...panels.map((panel) => panel.link), ...art, ...steps];
  for (const link of links) {
    if (!link.dataset.step) link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', (event) => {
      if (!isPlainClick(event)) return;
      event.preventDefault();
      if (link.dataset.step) history.replaceState(null, '', link.href);
      else {
        // WebKit does not focus links on pointer activation. Give the native
        // dialog an explicit return target without moving the gallery scroll.
        link.focus({ preventScroll: true });
        history.pushState(null, '', link.href);
      }
      renderLocation(Number(link.dataset.step ?? 0));
    });
  }

  for (const dialog of [viewer, ...panels.map((panel) => panel.dialog)]) {
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      history.back();
    });
    dialog.addEventListener('click', (event) => {
      const target = event.target;
      if (!isPlainClick(event) || !(target instanceof Element)) return;
      if (target === dialog || target.matches('.lightbox') || target.closest('.close')) {
        event.preventDefault();
        history.back();
      }
    });
  }
  window.addEventListener('popstate', () => renderLocation());
}
