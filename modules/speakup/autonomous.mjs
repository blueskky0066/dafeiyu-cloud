const minute = 60_000;
const pause = 3 * minute;
const reconsider = 60 * minute;
const deadline = 2 * minute;

function replyText(value) {
  const text = String(value ?? '').trim();
  if (!text || text.includes('[沉默]') || text.includes('【沉默】')) return '';
  if (text.length > 140 || /[<>\[\]{}]|\|\|\|/.test(text)) return '';
  return text.replace(/\s+/g, ' ');
}

export function createAutonomousSpeakUp({
  now = Date.now, eligible, conversation, checkpoint, ask, send, load, save,
}) {
  const started = now();
  let disposed = false;
  let running = false;

  function context() {
    return disposed ? null : eligible();
  }

  function day(at) {
    return new Date(at).toDateString();
  }

  function state() {
    const scope = context();
    const current = scope && load(scope.key);
    if (!current) return { count: 0, last: 0, nextAt: 0, mode: 'autonomous' };
    return { ...current, count: current.day === day(now()) ? current.count : 0, mode: 'autonomous' };
  }

  async function tick() {
    if (running) return 'busy';
    const scope = context();
    if (!scope) return 'off';
    const stamp = checkpoint(scope.chatId);
    if (stamp === null) return 'busy';
    const at = now();
    const history = conversation(scope.chatId);
    const prior = load(scope.key) ?? {};
    const fresh = history.ownerAt > (prior.consideredOwnerAt || 0);
    const due = fresh
      ? Math.max(started + pause, history.lastAt + pause)
      : Math.max(started + pause, history.lastAt + pause, prior.nextAt || started + reconsider);
    if (at < due) return 'waiting';

    const active = () => {
      const current = context();
      return current?.key === scope.key && now() - at < deadline
        && checkpoint(scope.chatId) === stamp;
    };

    running = true;
    try {
      const reserved = {
        ...prior,
        day: day(at),
        count: prior.day === day(at) ? (prior.count || 0) : 0,
        consideredOwnerAt: history.ownerAt,
        lastDecisionAt: at,
        nextAt: at + reconsider,
      };
      save(scope.key, reserved);
      if (!active()) return 'superseded';
      const text = replyText(await ask({ ...history, fresh, idleMinutes: Math.round((at - (history.lastAt || started)) / minute) }));
      if (!active()) return 'superseded';
      if (!text || history.lines.some(line => line.from === 'self' && replyText(line.text) === text)) return 'silent';
      if (!await send(scope.chatId, text, active)) return 'not_accepted';
      const finished = now();
      save(scope.key, {
        ...reserved, day: day(finished), count: (reserved.day === day(finished) ? reserved.count : 0) + 1,
        last: finished, nextAt: finished + reconsider,
      });
      return 'accepted';
    } finally {
      running = false;
    }
  }

  return { tick, state, dispose: () => { disposed = true; } };
}
