import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutonomousSpeakUp } from './autonomous.mjs';

const minute = 60_000;

function fixture() {
  const f = {
    now: Date.UTC(2026, 10, 11, 4),
    enabled: true, key: 'owner', stamp: '1', stored: new Map(),
    calls: [], sends: [], answer: '刚才那件事我又想到一点。',
  };
  f.history = { lastAt: f.now, ownerAt: f.now, lines: [{ from: 'owner', text: '聊到一半' }] };
  f.options = {
    now: () => f.now,
    eligible: () => f.enabled ? { key: f.key, chatId: 'private:12345' } : null,
    conversation: () => f.history,
    checkpoint: () => f.stamp,
    ask: async context => { f.calls.push(context); return f.answer; },
    send: async (chat, text, guard) => {
      if (!guard()) return false;
      f.sends.push({ chat, text });
      return true;
    },
    load: key => f.stored.get(key),
    save: (key, row) => f.stored.set(key, row),
  };
  f.bot = createAutonomousSpeakUp(f.options);
  return f;
}

test('短停顿后自己决定，随后按长闲置周期评估且不受四次上限', async () => {
  const f = fixture();
  f.now += 2 * minute;
  assert.equal(await f.bot.tick(), 'waiting');
  f.now += minute;
  for (let i = 0; i < 5; i++) {
    assert.equal(await f.bot.tick(), 'accepted');
    assert.equal(await f.bot.tick(), 'waiting');
    f.now += 60 * minute;
  }
  assert.equal(f.bot.state().count, 5);
  assert.deepEqual(f.calls.map(c => c.fresh), [true, false, false, false, false]);
});

test('沉默不产生发送，新用户来往后可再次判断', async () => {
  const f = fixture();
  f.answer = '[沉默]';
  f.now += 3 * minute;
  assert.equal(await f.bot.tick(), 'silent');
  assert.equal(f.sends.length, 0);
  assert.equal(await f.bot.tick(), 'waiting');
  f.now += minute;
  f.history.ownerAt = f.history.lastAt = f.now;
  f.stamp = '2';
  f.now += 3 * minute;
  f.answer = '我想起来了。';
  assert.equal(await f.bot.tick(), 'accepted');
  assert.equal(f.bot.state().count, 1);
});

test('并发、回复在途、新入站、切换主人和卸载不产生过期发送', async () => {
  for (const change of ['input', 'owner', 'off', 'unload', 'timeout']) {
    const f = fixture();
    let release;
    f.options.ask = () => new Promise(resolve => { release = resolve; });
    f.bot = createAutonomousSpeakUp(f.options);
    f.now += 3 * minute;
    f.stamp = null;
    assert.equal(await f.bot.tick(), 'busy');
    f.stamp = '1';
    const inflight = f.bot.tick();
    assert.equal(await f.bot.tick(), 'busy');
    if (change === 'input') f.stamp = '2';
    if (change === 'owner') f.key = 'other';
    if (change === 'off') f.enabled = false;
    if (change === 'unload') f.bot.dispose();
    if (change === 'timeout') f.now += 2 * minute;
    release('接着说一句。');
    assert.equal(await inflight, 'superseded');
    assert.equal(f.sends.length, 0);
  }
});

test('保留检查机会的预约，重启后不重跑失败或结果不明的发送', async () => {
  const f = fixture();
  f.options.send = async () => false;
  f.bot = createAutonomousSpeakUp(f.options);
  f.now += 3 * minute;
  assert.equal(await f.bot.tick(), 'not_accepted');
  assert.equal(f.bot.state().count, 0);
  f.bot = createAutonomousSpeakUp(f.options);
  f.now += 4 * minute;
  assert.equal(await f.bot.tick(), 'waiting');
  assert.equal(f.calls.length, 1);
});

test('存储失败阻止模型调用；拒绝工具标记或与前文完全重复的输出', async () => {
  const f = fixture();
  f.now += 3 * minute;
  const blocked = createAutonomousSpeakUp({ ...f.options, save: () => { throw Error('storage'); } });
  f.now += 3 * minute;
  await assert.rejects(blocked.tick(), /storage/);
  assert.equal(f.calls.length, 0);
  f.answer = '<poke>';
  assert.equal(await f.bot.tick(), 'silent');
  f.now += 60 * minute;
  f.answer = '上次说过了。';
  f.history.lines.push({ from: 'self', text: f.answer });
  assert.equal(await f.bot.tick(), 'silent');
  assert.equal(f.sends.length, 0);
});
