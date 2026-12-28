import type { AppData, SavedData } from './types.ts';

/** saved：都存上了；retrying：没存上，正在自动重试；full：超过上限；replaced：别处改过，已换成最新的。 */
export type KeeperState = 'saved' | 'retrying' | 'full' | 'replaced';
export type Keeper = ReturnType<typeof keepData>;

/** 浏览器只让页面关闭后继续发这么大的请求。 */
const KEEPALIVE_MAX = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 管正式数据：小工具一改就存到服务器，一次只发一个请求，后面的合并成最新的一份。
 * 别的标签页先改过时不硬盖，换成服务器上的那份。
 */
export function keepData(url: string, on: {
  /** 服务器上的数据比这里新，要用它重新打开小工具。 */
  replace: (data: AppData) => void;
  state: (state: KeeperState) => void;
  /** 页面现在看不看得见。看不见时先不换，免得几个标签页互相抢着写。 */
  visible: () => boolean;
}, pause = { between: 300, retry: 3000 }) {
  const writer = crypto.randomUUID();
  let seq = 0;
  let saved: SavedData = { data: {}, revision: 0 };
  let dirty = false;
  let sending = false;
  let stale = false;
  let closed = false;

  const put = () => {
    const body = JSON.stringify({ data: saved.data, revision: saved.revision, writer, seq: ++seq });
    return fetch(url, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body,
      keepalive: new Blob([body]).size < KEEPALIVE_MAX,
    });
  };

  const adopt = (next: SavedData, state: KeeperState) => {
    saved = next;
    dirty = false;
    stale = false;
    on.state(state);
    on.replace(next.data);
  };

  async function pump(): Promise<void> {
    if (sending) return;
    sending = true;
    while (dirty && !stale && !closed) {
      dirty = false;
      const res = await put().catch(() => null);
      if (res?.ok) {
        saved = { ...saved, revision: (await res.json()).revision };
        on.state('saved');
        await sleep(pause.between);
      } else if (res?.status === 409) {
        const latest: SavedData = await res.json();
        if (on.visible()) adopt(latest, 'replaced');
        else stale = true;
      } else if (res?.status === 413) {
        on.state('full');
      } else if (res?.status === 404) {
        closed = true;
      } else {
        dirty = true;
        on.state('retrying');
        await sleep(pause.retry);
      }
    }
    sending = false;
  }

  return {
    current: () => saved.data,
    /** 打开项目时，用服务器给的数据起头。 */
    load(next: SavedData) {
      saved = next;
      dirty = stale = false;
    },
    /** 小工具改了数据。 */
    change(data: AppData) {
      saved = { ...saved, data };
      dirty = true;
      void pump();
    },
    /** 切回这个标签页时，看看别的标签页有没有改过。 */
    async refresh() {
      if (sending || (dirty && !stale)) return;
      const res = await fetch(url).catch(() => null);
      if (!res?.ok) return;
      const latest: SavedData = await res.json();
      if (sending || (dirty && !stale)) return;
      if (stale || latest.revision > saved.revision) adopt(latest, stale ? 'replaced' : 'saved');
    },
    /** 页面要关了，还没发出去的赶紧发。 */
    flush() {
      if (dirty && !stale && !closed) {
        dirty = false;
        void put().catch(() => {});
      }
    },
  };
}
