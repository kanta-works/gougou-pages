import { twitchLogin } from '../data/site';

type Status = 'live' | 'offline' | 'unknown';
const labels = { live: '直播中', offline: '未開台', unknown: '看頻道' };
const refreshInterval = 120_000;

// Only a matching public channel with an explicit null stream means offline.
function readStatus(data: unknown): Status {
  if (!Array.isArray(data)) return 'unknown';
  const channel = data.find((user) => user?.login === twitchLogin);
  if (!channel || channel.banned) return 'unknown';
  if (channel.stream === null) return 'offline';
  return channel.stream?.type === 'live' && channel.stream.id ? 'live' : 'unknown';
}

export function enableStreamStatus() {
  // One request updates the header and both information dialogs.
  const links = document.querySelectorAll<HTMLAnchorElement>('[data-twitch]');
  if (!links.length) return;

  let nextCheck = 0;
  let busy = false;
  let timer: number | undefined;

  function render(state: Status) {
    for (const link of links) {
      if (link.dataset.state !== state) {
        link.dataset.state = state;
        link.querySelector('.status')!.textContent = labels[state];
      }
      link.title =
        state === 'unknown'
          ? '暫時無法確認開台狀態，前往 Twitch 頻道'
          : 'Twitch · ' + labels[state];
    }
  }

  async function refresh() {
    window.clearTimeout(timer);
    if (busy || document.hidden) return;
    const remaining = nextCheck - Date.now();
    if (remaining > 0) {
      timer = window.setTimeout(refresh, remaining);
      return;
    }

    busy = true;
    const request = new AbortController();
    const timeout = window.setTimeout(() => request.abort(), 6000);
    try {
      const res = await fetch(
        'https://api.ivr.fi/v2/twitch/user?login=' + encodeURIComponent(twitchLogin),
        {
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
          signal: request.signal,
        },
      );
      render(res.ok ? readStatus(await res.json()) : 'unknown');
    } catch {
      render('unknown');
    } finally {
      window.clearTimeout(timeout);
      busy = false;
      nextCheck = Date.now() + refreshInterval;
      if (!document.hidden) timer = window.setTimeout(refresh, refreshInterval);
    }
  }

  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('online', () => {
    nextCheck = 0;
    void refresh();
  });
  void refresh();
}
