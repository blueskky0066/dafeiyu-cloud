import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveBrowser } from './live.mjs';

const owner = { chatId: 'private:12345', allowed: () => true };
const post = id => ({ linkid: String(id), title: 'Post ' + id });
const video = id => ({ bvid: 'BV' + String(id).padStart(10, '0'), title: 'Video ' + id });
const feed = links => Response.json({ ok: true, result: { links } });

test('小黑盒刷新首页并在重复后继续翻页，结果按会话去重', async () => {
  const offsets = [];
  const browser = createLiveBrowser({
    fetchImpl: async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:63482/heybox/rpc');
      const { path, params } = JSON.parse(options.body);
      assert.equal(path, '/bbs/app/feeds');
      offsets.push(params.offset);
      return feed(params.offset === '0' ? [post(1), post(1), post(2)] : [post(2), post(3)]);
    },
  });
  const refresh = chat => browser.browse({ source: 'heybox', count: 2 }, chat);
  assert.deepEqual((await refresh(owner)).records.map(r => r.id), ['1', '2']);
  assert.deepEqual((await refresh(owner)).records.map(r => r.id), ['3']);
  assert.deepEqual((await refresh({ ...owner, chatId: 'group:54321' })).records.map(r => r.id), ['1', '2']);
  assert.deepEqual(offsets, ['0', '0', '3', '0']);
});

test('B 站热门与关键词走不同原生入口，已返回候选不会再次推荐', async () => {
  const calls = [];
  const browser = createLiveBrowser({
    createBiliApi: () => ({
      popular: async ({ ps }) => { calls.push(['popular', ps]); return [video(1)]; },
      search: async (term, { page }) => {
        calls.push(['search', term, page]);
        return page === 1 ? [video(1), { bvid: 'not-a-bv', title: 'invalid' }] : [video(2)];
      },
    }),
  });
  const popular = await browser.browse({ source: 'bili' }, owner);
  assert.equal(popular.records[0].id, video(1).bvid);
  const result = await browser.browse({ source: 'bili', keyword: ' 独立游戏 ' }, owner);
  assert.deepEqual(result.records.map(r => r.url), ['https://www.bilibili.com/video/' + video(2).bvid]);
  assert.deepEqual(calls, [['popular', 20], ['search', '独立游戏', 1], ['search', '独立游戏', 2]]);
});

test('被停用、参数错误和占用时不会再次取源，迟到候选不会加入去重', async () => {
  let allowed = true;
  let release;
  let requests = 0;
  const browser = createLiveBrowser({
    fetchImpl: async () => {
      requests++;
      if (requests === 1) return new Promise(resolve => { release = resolve; });
      return feed([post(1)]);
    },
  });
  const args = { source: 'heybox' };
  const scope = { ...owner, allowed: () => allowed };
  assert.equal((await browser.browse({ source: 'heybox', keyword: 'invalid' }, scope)).ok, false);
  const pending = browser.browse(args, scope);
  assert.equal((await browser.browse(args, scope)).ok, false);
  allowed = false;
  release(feed([post(1)]));
  assert.equal((await pending).ok, false);
  assert.equal((await browser.browse(args, scope)).ok, false);
  assert.equal(requests, 1);
  allowed = true;
  assert.deepEqual((await browser.browse(args, scope)).records.map(r => r.id), ['1']);
});

test('到期和卸载中断在途请求，空流与上游失败有不同结果', async () => {
  for (const stop of ['timeout', 'dispose']) {
    const timer = new AbortController();
    let signal;
    const browser = createLiveBrowser({
      deadline: () => timer.signal,
      fetchImpl: async (_, options) => {
        signal = options.signal;
        return new Promise((_, reject) => signal.addEventListener('abort', reject, { once: true }));
      },
    });
    const pending = browser.browse({ source: 'heybox' }, owner);
    if (stop === 'timeout') timer.abort();
    else browser.dispose();
    assert.equal(signal.aborted, true);
    assert.equal((await pending).ok, false);
  }

  const responses = [feed([]), Response.json({ ok: false }), feed([post(4)])];
  const browser = createLiveBrowser({ fetchImpl: async () => responses.shift() });
  const browse = () => browser.browse({ source: 'heybox' }, owner);
  assert.deepEqual((await browse()).records, []);
  assert.equal((await browse()).ok, false);
  assert.deepEqual((await browse()).records.map(r => r.id), ['4']);
});
