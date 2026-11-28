const HEYBOX_ORIGIN = 'http://127.0.0.1:63482';
const BILI_ORIGIN = 'https://api.bilibili.com';
const HISTORY_MS = 6 * 60 * 60 * 1000;

const clean = (value, length) => Array.from(String(value ?? '').trim()).slice(0, length).join('');

function video(row, now) {
  const id = String(row?.bvid ?? '');
  const title = clean(row?.title, 160);
  if (!/^BV[0-9A-Za-z]{10}$/.test(id) || !title) return null;
  return {
    id, title, author: clean(row.author, 80),
    publishedAt: Number.isFinite(row.pubdate) && row.pubdate > 0 && row.pubdate <= now
      ? new Date(row.pubdate).toISOString() : undefined,
    url: 'https://www.bilibili.com/video/' + id,
  };
}

function post(row) {
  const id = String(row?.linkid ?? '');
  const title = clean(row?.title, 160);
  if (!/^\d{1,24}$/.test(id) || !title) return null;
  return { id, title, url: 'https://www.xiaoheihe.cn/app/bbs/link/' + id };
}

export function createLiveBrowser({
  createBiliApi, getCookie, fetchImpl = fetch, now = Date.now,
  deadline = () => AbortSignal.timeout(18000),
}) {
  const lifecycle = new AbortController();
  const inFlight = new Set();
  const recent = new Map();

  async function browse(args, { chatId, allowed }) {
    const { source, keyword = '', count = 4 } = args ?? {};
    if (!['bili', 'heybox'].includes(source) || typeof keyword !== 'string'
      || keyword.length > 80 || source === 'heybox' && keyword.trim()
      || !Number.isInteger(count) || count < 1 || count > 6) {
      return { ok: false, message: '请选择 B 站或小黑盒，数量限 1–6 条。只有 B 站支持输入公开搜索关键词。' };
    }
    if (!allowed() || lifecycle.signal.aborted) return { ok: false, message: '当前会话的实时浏览已停用。' };
    if (inFlight.has(source)) return { ok: false, message: '这个平台正在刷新，等当前请求完成后再试。' };

    const signal = AbortSignal.any([lifecycle.signal, deadline()]);
    const check = () => {
      signal.throwIfAborted();
      if (!allowed()) throw new Error('当前会话已停用');
    };
    const request = (origin, url, options = {}) => {
      check();
      if (new URL(url).origin !== origin) throw new Error('实时取源地址无效');
      return fetchImpl(url, {
        ...options, redirect: 'error',
        signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
      });
    };

    inFlight.add(source);
    try {
      const key = chatId + ':' + source;
      const previous = recent.get(key);
      const seen = new Set(previous && now() - previous.at < HISTORY_MS ? previous.ids : []);
      const term = keyword.trim();
      const api = source === 'bili' ? createBiliApi({
        getCookie, fetchImpl: (url, options) => request(BILI_ORIGIN, url, options),
      }) : null;
      const records = [];
      let offset = 0;
      for (let page = 1; page <= 3 && !records.length; page++) {
        check();
        let items;
        if (source === 'bili') {
          items = term ? await api.search(term, { page }) : await api.popular({ ps: 20 });
        } else {
          const response = await request(HEYBOX_ORIGIN, HEYBOX_ORIGIN + '/heybox/rpc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              path: '/bbs/app/feeds', params: { offset: String(offset), pull: '0', dw: '800' },
            }),
          });
          check();
          const data = await response.json();
          check();
          if (data.code === 'relogin') return { ok: false, message: '小黑盒登录已失效，需要重新登录。' };
          if (!response.ok || data.ok !== true) throw new Error('小黑盒推荐暂不可用');
          items = data.result?.links;
        }
        check();
        if (!Array.isArray(items)) throw new Error('平台未返回列表');
        if (!items.length) break;
        offset += items.length;
        for (const row of items) {
          const item = source === 'bili' ? video(row, now()) : post(row);
          if (!item || seen.has(item.id)) continue;
          records.push(item);
          seen.add(item.id);
          if (records.length === count) break;
        }
        if (source === 'bili' && !term) break;
      }

      check();
      if (records.length) {
        recent.delete(key);
        recent.set(key, { at: now(), ids: [...seen].slice(-120) });
        if (recent.size > 64) recent.delete(recent.keys().next().value);
      }
      return {
        ok: true, source, records,
        message: records.length
          ? source === 'bili'
            ? '这些是刚取得的视频候选。选中后用 bili_video_full 或 bili_video_watch 获取实际内容。'
            : '这些是刚取得的帖子候选。选中后用 heybox_post 读正文。'
          : source === 'bili'
            ? '这次没有找到近期未返回的候选。可以换个关键词试试。'
            : '这几页没有近期未返回的候选。',
      };
    } catch {
      return { ok: false, message: !allowed() || lifecycle.signal.aborted
        ? '当前会话的实时浏览已停用。'
        : signal.aborted ? '平台刷新超时。' : '平台暂时没有返回可用数据。' };
    } finally {
      inFlight.delete(source);
    }
  }

  return { browse, dispose: () => lifecycle.abort() };
}
