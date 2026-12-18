import type { Submission, createInbox } from './model';
export type { Submission };

// 僅供本機原型使用。作者分頁在記憶體內處理試投件，沒有伺服器、持久化或真正的認證。
const prefix = 'gougou-preview-';
export function hostPreview(inbox: ReturnType<typeof createInbox>, refresh: () => void) {
  const key = crypto.randomUUID();
  const bus = new BroadcastChannel(prefix + key);
  const announce = () => bus.postMessage({ type: 'state', open: inbox.open });
  bus.onmessage = async ({ data }) => {
    if (data?.type === 'read') return announce();
    if (data?.type !== 'submit') return;
    const reply = { type: 'reply', id: data.id };
    try {
      const result = await inbox.submit(data.payload);
      bus.postMessage({ ...reply, ...result });
      refresh();
    } catch (error) {
      bus.postMessage({ ...reply, error: error instanceof Error ? error.message : 'INVALID' });
    }
  };
  function stop() {
    inbox.setOpen(false);
    bus.postMessage({ type: 'state', open: null });
    bus.close();
  }
  return { href: '/commission/#' + key, announce, stop };
}

export function connectVisitor(update: (open: boolean | null) => void) {
  const key = location.hash.slice(1);
  const bus = new BroadcastChannel(prefix + key);
  let expiry: number;
  let pending:
    | {
        id: string;
        resolve: (result: { receipt: string }) => void;
        reject: (reason: Error) => void;
      }
    | undefined;
  bus.onmessage = ({ data }) => {
    if (data?.type === 'state') {
      window.clearTimeout(expiry);
      update(typeof data.open === 'boolean' ? data.open : null);
      expiry = window.setTimeout(() => update(null), 15000);
    }
    if (data?.type === 'reply' && pending && pending.id === data.id) {
      if (data.receipt) pending.resolve({ receipt: data.receipt });
      else pending.reject(new Error(data.error));
      pending = undefined;
    }
  };
  const read = () => bus.postMessage({ type: 'read' });
  window.setInterval(read, 5000);
  window.addEventListener('focus', read);
  read();
  return {
    submit(payload: Submission) {
      return new Promise<{ receipt: string }>((resolve, reject) => {
        if (pending) return reject(new Error('OFFLINE'));
        const id = crypto.randomUUID();
        pending = { id, resolve, reject };
        bus.postMessage({ type: 'submit', id, payload });
        window.setTimeout(() => {
          if (pending?.id !== id) return;
          pending = undefined;
          reject(new Error('OFFLINE'));
        }, 6500);
      });
    },
  };
}
