import { icon, e, brand, heroArt, avatar } from './graphics.js';
import { followupPage, bindFollowup } from './followup-editor.js';
import { editMemory } from './memory-editor.js';
import { lifePage, bindLife } from './life-editor.js';
import { traceEvidence, traceAction } from './diagnostics-editor.js';
import { learningPage, bindLearning } from './learning-editor.js';
import { worldPage, bindWorld } from './world-editor.js';
const app = document.querySelector('#app'),
  modal = document.querySelector('#modal');
const state = {
  csrf: '',
  characters: [],
  audit: [],
  filter: 'all',
  route: 'overview',
  id: null,
  tab: 'overview',
  character: null,
  runtime: null,
  version: 0,
  render: 0,
  memories: [],
  conversations: [],
  session: 'default',
  personaHash: '',
  group: null
};
const statusName = {
  online: '运行中',
  attention: '需检查',
  offline: '连接不可用',
  configured: '已配置',
  unconfigured: '待接入'
};
const providerName = {
  dsh: 'DSH · WorkBuddy',
  gemini: 'Google Gemini',
  grok: 'xAI Grok',
  openai: 'OpenAI',
  compatible: '兼容 API',
  claude: 'Claude · 私有网关'
};
const label = (id) => state.characters.find((c) => c.id === id)?.name || '系统';
const date = (v, full = false) => {
  if (!v) return '—';
  let d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v);
  if (Number.isNaN(+d)) return '—';
  return d.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    ...(full
      ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }
      : { hour: '2-digit', minute: '2-digit' })
  });
};
const badge = (s) => `<span class="badge ${e(s)}">${e(statusName[s] || s || '未知')}</span>`;
const hasDsh = (c) => c?.runtimeType === 'dsh' || c?.provider === 'dsh';
function toast(message, error = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' error' : '');
  el.textContent = message;
  const container = document.querySelector('#toasts');
  container.append(el);
  while (container.children.length > 2) container.firstElementChild.remove();
  setTimeout(() => el.remove(), 4000);
}
async function api(path, { method = 'GET', data } = {}) {
  const r = await fetch('/api' + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-csrf-token': state.csrf },
    body: data === undefined ? undefined : JSON.stringify(data)
  });
  const j = await r.json();
  if (!r.ok) {
    if (r.status === 401 && path !== '/login') {
      state.pageCleanup?.();
      state.pageCleanup = null;
      state.csrf = '';
      state.render++;
      authView(false);
      throw Error('登录已失效，请重新登录');
    }
    throw Error(j.error || '请求未完成');
  }
  return j;
}
// Page actions may finish on the server after the user has moved on. Stop
// their continuation before it can close another dialog, toast or navigate.
function scopedApi() {
  const generation = state.render;
  return async (...args) => {
    // Logout is a global session action, independent of the originating page.
    if (args[0] === '/logout') return api(...args);
    const content = modal.firstElementChild,
      wasOpen = modal.open;
    const current = () =>
      generation === state.render && content === modal.firstElementChild && (!wasOpen || modal.open);
    const stale = () =>
      Object.assign(Error('页面或编辑窗口已变化，忽略迟到响应'), { staleUiResponse: true });
    if (!current()) throw stale();
    try {
      const result = await api(...args);
      if (!current()) throw stale();
      return result;
    } catch (error) {
      if (!current()) throw stale();
      throw error;
    }
  };
}
function empty(title, description = '', name = 'leaf') {
  return `<div class="empty">${icon(name)}${e(title)}${description ? `<p>${e(description)}</p>` : ''}</div>`;
}
function showModal(title, body) {
  modal.innerHTML = `<div class="modal-head"><h2>${e(title)}</h2><button class="close-modal" data-action="close-modal" aria-label="关闭">×</button></div>${body}`;
  modal.showModal();
}
function confirmChange(title, description, diff) {
  return new Promise((resolve) => {
    showModal(
      title,
      `<p class="modal-note">${e(description)}</p><pre class="diff">${e(diff)}</pre><div class="form-actions"><button class="btn" data-choice="cancel">取消</button><button class="btn primary" data-choice="confirm">确认保存</button></div>`
    );
    const fn = (ev) => {
      const b = ev.target.closest('[data-choice]');
      if (b) {
        modal.removeEventListener('click', fn);
        modal.close();
        resolve(b.dataset.choice === 'confirm');
      }
    };
    modal.addEventListener('click', fn);
    modal.addEventListener(
      'close',
      () => {
        modal.removeEventListener('click', fn);
        resolve(false);
      },
      { once: true }
    );
  });
}
function authView(setup = false) {
  app.innerHTML = `<div class="auth-page"><div class="auth-story">${brand}<h1>独立的个体，<br>共同的世界。</h1><p>给每一个 AI 属于自己的身份、记忆与日常。<br>在共栖，照顾好他们各自的小世界。</p>${heroArt}</div><div class="auth-form-wrap"><form class="auth-form" id="auth-form"><div class="eyebrow">YOUR PRIVATE WORKSPACE</div><h2>${setup ? '建立你的管理空间' : '欢迎回来'}</h2><p class="subtitle">${setup ? '设置管理密码，开启你的 AI 角色工作台。' : '登录共栖，看看大家最近怎么样。'}</p>${setup ? '<div class="field"><label for="setup-token">初始化口令</label><input id="setup-token" name="token" autocomplete="off" required><span class="help">填写服务数据目录中 setup-token 文件里的口令。</span></div>' : ''}<div class="field"><label for="password">${setup ? '管理密码（至少 12 位）' : '管理密码'}</label><input id="password" type="password" name="password" autocomplete="${setup ? 'new-password' : 'current-password'}" ${setup ? 'minlength="12"' : ''} maxlength="256" required></div><div class="form-error" id="auth-error" role="alert"></div><button class="btn primary" type="submit">${setup ? '创建管理空间' : '进入工作台'} ${icon('arrow')}</button><p class="auth-foot">${icon('lock')} 私人管理空间 · 角色数据独立保存<br>模型凭据仅保存在服务端，页面不会返回已存密钥。</p></form></div></div>`;
  const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (setup && fragment.has('setup')) {
    document.querySelector('#setup-token').value = fragment.get('setup');
    history.replaceState(null, '', location.pathname);
  }
  document.querySelector('#auth-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const button = ev.target.querySelector('button');
    button.disabled = true;
    try {
      const j = await api(setup ? '/setup' : '/login', {
        method: 'POST',
        data: Object.fromEntries(new FormData(ev.target))
      });
      state.csrf = j.csrf;
      if (!location.hash) location.hash = '#overview';
      await refresh();
      await navigate();
    } catch (err) {
      document.querySelector('#auth-error').textContent = err.message;
    } finally {
      button.disabled = false;
    }
  };
}
async function refresh(request = api) {
  const [c, a] = await Promise.all([request('/characters'), request('/audit')]);
  state.characters = c.characters;
  state.audit = a.items;
}
const navs = [
  ['overview', 'grid', '总览'],
  ['characters', 'users', '角色成员'],
  ['conversations', 'chat', '对话记录'],
  ['memories', 'brain', '记忆档案'],
  ['audit', 'activity', '运行日志'],
  ['settings', 'settings', '系统设置']
];
function shell(content) {
  const current = state.route === 'character' ? 'characters' : state.route;
  app.innerHTML = `<div class="shell"><aside class="sidebar">${brand}<div class="workspace"><span class="square">${icon('leaf')}</span><span>Kira 的 AI 空间</span></div><div class="nav-label">工作空间</div><nav>${navs
    .slice(0, 4)
    .map(
      ([id, i, n]) =>
        `<a class="navlink ${current === id ? 'active' : ''}" href="#${id}">${icon(i)}${n}${id === 'characters' ? `<span class="count">${state.characters.length}</span>` : ''}</a>`
    )
    .join('')}<div class="nav-label">管理</div>${navs
    .slice(4)
    .map(
      ([id, i, n]) =>
        `<a class="navlink ${current === id ? 'active' : ''}" href="#${id}">${icon(i)}${n}</a>`
    )
    .join(
      ''
    )}</nav><div class="sidebar-bottom"><div class="private-label">${icon('shield')} 角色数据独立保存</div><div class="user"><div class="user-avatar">K</div><div><h3 class="small">Kira</h3><p class="muted small">空间管理员</p></div><button class="logout" data-action="logout" aria-label="退出登录">${icon('logout')}</button></div></div></aside><main class="main"><header class="topbar"><div class="breadcrumb"><button class="mobile-toggle" data-action="mobile-menu" aria-label="打开导航">${icon('menu')}</button><span>工作空间</span>${icon('chevron')}<span>${e(state.route === 'character' ? state.character?.name : navs.find((x) => x[0] === state.route)?.[2] || '总览')}</span></div><div class="top-actions"><span class="date">${new Date().toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'long' })}</span><span class="divider"></span><span class="private-chip">${icon('lock')} 私人空间</span></div></header><div class="content">${content}<footer class="footer"><span>${icon('leaf')} 共栖 · 给每个 AI 一个自己的世界</span><span>COHABIT CONSOLE · v0.8.0</span></footer></div></main></div>`;
}
function card(c) {
  const s = c.runtime?.status || 'unconfigured';
  return `<article class="character-card"><div class="card-top">${avatar(c)}${badge(s)}</div><a class="card-name" href="#character/${e(c.id)}/overview">${e(c.name)}</a><p class="card-handle">${e(c.id === 'dafeiyu' ? 'THE LITTLE WHALE' : c.provider + ' · INDEPENDENT SPACE')}</p><p class="card-description">${e(c.summary || '一个独立的 AI 角色，拥有自己的故事。')}</p><div class="card-provider">${icon('server')}<span>${e(c.config.model || providerName[c.provider] + ' · 待配置模型')}</span></div><div class="card-foot"><span>${c.qqAccount ? 'QQ ' + e(c.qqAccount) : '尚未绑定对外账号'}</span><a href="#character/${e(c.id)}/overview">进入空间 ${icon('arrow')}</a></div></article>`;
}
function cards() {
  const filtered = state.characters.filter(
    (c) =>
      state.filter === 'all' ||
      (state.filter === 'online' ? c.runtime.status === 'online' : c.runtime.status !== 'online')
  );
  return filtered.length ? filtered.map(card).join('') : empty('当前分类下还没有角色');
}
function activities(items, limit = 4) {
  return items.length
    ? items
        .slice(0, limit)
        .map(
          (a) =>
            `<div class="activity"><div class="activity-icon">${icon('activity')}</div><div class="activity-main"><p>${e(a.action)}</p><span class="small">${e(label(a.character_id))}${a.detail ? ' · ' + e(a.detail) : ''}</span></div><time>${date(a.created_at, true)}</time></div>`
        )
        .join('')
    : empty('这里会记录真实的管理操作', '创建角色、修改配置后，记录会出现在这里。', 'clock');
}
function overview() {
  const n = state.characters.length,
    on = state.characters.filter((c) => c.runtime.status === 'online').length,
    config = state.characters.filter((c) => c.runtime.status === 'unconfigured').length;
  const d = state.characters.find((c) => c.id === 'dafeiyu');
  shell(
    `<section class="page-heading"><div><div class="eyebrow">WORKSPACE OVERVIEW</div><h1>每个 AI，都有自己的世界</h1><p class="subtitle">在这里照顾每一位成员，让连接、记忆与日常井然有序。</p></div><div class="heading-actions"><button class="btn text" data-action="refresh">${icon('refresh')} 刷新</button><button class="btn primary" data-action="create">${icon('plus')} 添加角色</button></div></section>${d?.runtime.status !== 'online' ? '<div class="notice">大肥鱼的 QQ 连接需要检查。<a href="#character/dafeiyu/qq">进入 QQ 连接页处理 →</a></div>' : ''}<section class="hero"><div><div class="pill">${icon('leaf')} 独立成长 · 共同生活</div><h2>不同的性格，同一个家。</h2><p>每位成员都有独立的人格、记忆和对外身份。<br>从大肥鱼开始，让你的 AI 伙伴们在这里慢慢相聚。</p></div>${heroArt}</section><section class="stats">${[
      [n, '角色成员', '位成员', 'users'],
      [on, '运行中的角色', '已连接', 'activity'],
      [config, '等待接入', '个角色', 'link'],
      [
        d?.runtime.source === 'live' ? '已连接' : '待连接',
        'DSH 运行系统',
        d?.runtime.source === 'live' ? '实时状态' : '尚无实时数据',
        'server'
      ]
    ]
      .map(
        ([num, l, unit, i]) =>
          `<div class="stat"><div><p class="stat-label">${l}</p><p class="stat-number">${num}<span>${unit}</span></p></div><div class="stat-icon">${icon(i)}</div></div>`
      )
      .join(
        ''
      )}</section><section><div class="section-heading"><div class="section-title"><h2>空间里的成员</h2><span class="muted">各自独立，也各有不同</span></div><div class="filters">${[
      ['all', '全部'],
      ['online', '运行中'],
      ['pending', '待连接']
    ]
      .map(
        ([k, l]) =>
          `<button class="filter ${state.filter === k ? 'active' : ''}" data-filter="${k}">${l}</button>`
      )
      .join(
        ''
      )}</div></div><div class="character-grid" id="character-grid">${cards()}</div></section><section class="lower-grid"><div class="panel"><div class="panel-head"><h3>最近动态</h3><a class="muted small" href="#audit">查看全部 ↗</a></div>${activities(state.audit)}</div><div class="panel isolation"><div class="leaf-icon">${icon('shield')}</div><h3>共同生活，保留独立</h3><p>人格、后台试聊与记忆按角色分别保存。<br>对外账号单独登记，连接状态以实际运行系统为准。</p><div class="isolation-tags"><span>独立人格</span><span>独立记忆</span><span>独立会话</span><span>独立凭据</span></div></div></section>`
  );
}
function startOverviewPolling() {
  const token = state.render;
  let stopped = false,
    timer;
  state.pageCleanup = () => {
    stopped = true;
    clearTimeout(timer);
  };
  async function tick() {
    if (stopped || state.render !== token) return;
    try {
      if (!document.hidden) {
        await refresh();
        if (!stopped && state.render === token) overview();
      }
    } catch {
    } finally {
      if (!stopped && state.render === token) timer = setTimeout(tick, 15000);
    }
  }
  timer = setTimeout(tick, 15000);
}
function characters() {
  shell(
    `<div class="page-heading"><div><div class="eyebrow">CHARACTERS</div><h1>角色成员</h1><p class="subtitle">管理每位成员的身份、连接与独立空间。</p></div><button class="btn primary" data-action="create">${icon('plus')} 添加角色</button></div><div class="search-row"><input class="search" placeholder="搜索角色名称或模型…" id="character-search" aria-label="搜索角色"></div><div class="character-grid" id="character-grid">${cards()}</div>`
  );
  document.querySelector('#character-search').oninput = (ev) => {
    const q = ev.target.value.toLowerCase();
    document.querySelector('#character-grid').innerHTML =
      state.characters
        .filter((c) => (c.name + ' ' + c.config.model + ' ' + c.qqAccount).toLowerCase().includes(q))
        .map(card)
        .join('') || empty('没有找到匹配的角色');
  };
}
const tabs = [
  ['overview', 'grid', '概览'],
  ['qq', 'link', 'QQ 连接'],
  ['persona', 'edit', '人格'],
  ['world', 'leaf', '角色世界'],
  ['life', 'leaf', '角色生活'],
  ['followup', 'chat', '相处与约定'],
  ['learning', 'brain', '理解与学习'],
  ['conversations', 'chat', '对话'],
  ['diagnostics', 'activity', '聊天诊断'],
  ['memories', 'brain', '记忆'],
  ['connection', 'link', '模型与账号'],
  ['group', 'users', '群聊策略'],
  ['modules', 'settings', '功能模块'],
  ['history', 'clock', '配置历史']
];
function detailFrame() {
  const c = state.character,
    r = state.runtime;
  shell(
    `<a class="back" href="#characters">${icon('back')} 返回角色成员</a><div class="detail-heading">${avatar(c, true)}<div><h1>${e(c.name)} ${badge(r.status)}</h1><p class="subtitle">${e(c.summary || providerName[c.provider])}</p></div></div><nav class="tabs" aria-label="角色工作台">${tabs
      .filter(
        (t) =>
          (t[0] !== 'world' || r.modules?.some((m) => m.id === 'claude-world')) &&
          (t[0] !== 'followup' || r.modules?.some((m) => m.id === 'conversation-followup')) &&
          (t[0] !== 'life' || r.modules?.some((m) => m.id === 'role-life')) &&
          (t[0] !== 'learning' || r.modules?.some((m) => m.id === 'social-learning')) &&
          (hasDsh(c) || !['group', 'modules', 'qq', 'diagnostics'].includes(t[0]))
      )
      .map(
        ([id, i, n]) =>
          `<a class="tab ${state.tab === id ? 'active' : ''}" href="#character/${e(c.id)}/${id}">${icon(i)}${n}</a>`
      )
      .join('')}</nav><div id="detail-body"><div class="loading">正在读取角色数据…</div></div>`
  );
}
function field(label, name, value = '', type = 'text', help = '') {
  return `<div class="field"><label for="f-${name}">${e(label)}</label><input id="f-${name}" name="${name}" type="${type}" value="${e(value)}" ${type === 'password' ? 'autocomplete="new-password"' : ''}>${help ? `<span class="help">${e(help)}</span>` : ''}</div>`;
}
// Keep fetched data local until the role, page generation and owning node match.
async function detailContent(token) {
  const c = state.character,
    id = c.id,
    r = state.runtime,
    tab = state.tab,
    body = document.querySelector('#detail-body'),
    pending = {};
  const active = () =>
    token === state.render &&
    state.id === id &&
    state.character?.id === id &&
    state.tab === tab &&
    body?.isConnected &&
    document.querySelector('#detail-body') === body;
  let html = '';
  const p = '/characters/' + encodeURIComponent(id);
  switch (tab) {
    case 'qq': {
      const data = await api(p + '/qq');
      pending.qqInitial = data;
      html = qqPage(data);
      break;
    }
    case 'diagnostics': {
      const data = await api(p + '/diagnostics');
      pending.diagnostics = data;
      html = diagnosticsPage(data);
      break;
    }
    case 'overview':
      html = `${r.source === 'unavailable' ? '<div class="notice">暂时无法连接 DSH。角色资料仍可管理，实时会话、记忆与运行设置将在连接恢复后显示。</div>' : ''}${!hasDsh(c) ? '<div class="notice good">这是独立角色空间。保存模型连接后可在后台试聊；QQ 账号登记与实际消息渠道连接分别管理。</div>' : ''}<div class="detail-grid"><div class="panel"><div class="panel-head"><h3>角色档案</h3><span class="tag">独立身份</span></div>${[
        ['角色名称', c.name],
        ['服务类型', providerName[c.provider]],
        ['对外 QQ 账号', c.qqAccount || '尚未登记'],
        ['模型', c.config.model || '待配置'],
        ['配置版本', 'v' + c.version],
        ['最近更新', date(c.updatedAt, true)]
      ]
        .map(([k, v]) => `<div class="kv"><span>${k}</span><span>${e(v)}</span></div>`)
        .join(
          ''
        )}<div class="form-actions"><a class="btn" href="#character/${id}/connection">管理连接 ${icon('arrow')}</a></div></div><div class="panel"><div class="panel-head"><h3>运行信息</h3></div>${[
        ['连接状态', statusName[r.status]],
        [
          '数据来源',
          r.source === 'live'
            ? '运行系统实时读取'
            : r.source === 'local'
              ? '本地角色资料'
              : '实时数据不可用'
        ],
        [
          'QQ 状态',
          { connected: '已连接', connecting: '连接中', disconnected: '未连接', stopped: '已停止' }[
            r.qqState
          ] || '待确认'
        ],
        ['QQ 已连接账号', r.account || '未读取到'],
        ['连接提示', r.connectionProblem || '—'],
        ['表情数量', r.stickers === undefined ? '—' : r.stickers + ' 张'],
        ['心情', typeof r.mood?.label === 'string' ? r.mood.label : '—'],
        ['检查时间', date(r.checkedAt, true)]
      ]
        .map(([k, v]) => `<div class="kv"><span>${k}</span><span>${e(v)}</span></div>`)
        .join(
          ''
        )}</div></div><div class="panel panel-spaced"><div class="panel-head"><h3>这个角色的最近动态</h3></div>${activities(
        state.audit.filter((a) => a.character_id === id),
        6
      )}</div>`;
      break;
    case 'followup': {
      const j = await api(p + '/followup');
      pending.followup = j;
      html = followupPage(j);
      break;
    }
    case 'life': {
      const j = await api(p + '/life');
      pending.life = j;
      html = lifePage(j, c.id);
      break;
    }
    case 'learning': {
      const j = await api(p + '/learning');
      pending.learning = j;
      html = learningPage(j, p);
      break;
    }
    case 'world': {
      const j = await api(p + '/world');
      pending.world = j;
      html = worldPage(j);
      break;
    }
    case 'persona': {
      const j = await api(p + '/persona');
      if (hasDsh(c)) pending.personaHash = j.hash;
      html = `<div class="panel"><div class="panel-head"><div><h3>人格与表达</h3><p class="subtitle">${hasDsh(c) ? '直接读取 DSH 当前人格，保存后从下一轮对话生效。' : '这份人格只属于当前角色，用于这个角色的后台试聊。'}</p></div><span class="tag">${j.source === 'live' ? '实时人格' : '角色专属'}</span></div><form id="persona-form"><div class="field"><label for="persona-body">人格内容</label><textarea class="persona-editor" id="persona-body" name="persona" maxlength="30000" required>${e(j.persona.body)}</textarea></div><div class="form-actions"><button class="btn primary" type="submit">${icon('check')} ${hasDsh(c) ? '预览并应用到 DSH' : '保存人格'}</button></div></form></div>`;
      pending.originalPersona = j.persona.body;
      break;
    }
    case 'connection':
      html = `<div class="notice good">凭据按角色分别保存。网页产品登录账号与模型 API 凭据分别配置；这里连接模型 API 或你自己的兼容网关。</div><div class="panel"><div class="panel-head"><h3>身份与模型连接</h3><span class="tag">配置 v${c.version}</span></div><form id="connection-form"><div class="form-grid">${field('角色名称', 'name', c.name)}${field('对外 QQ 账号（登记）', 'qqAccount', c.qqAccount, 'text', hasDsh(c) ? '当前由 NapCat 管理，后台保持现有登录账号。' : '登记后仍需接入该角色自己的消息渠道，才能收发 QQ 消息。')}${field('一句话介绍', 'summary', c.summary)}${field('模型名称', 'model', c.config.model, 'text', '填写此账号实际可访问的模型 ID。')}${field('API 服务地址', 'baseUrl', c.config.baseUrl, 'url', '填写包含版本路径的服务地址，如 https://api.openai.com/v1。')}<div class="field"><label for="f-protocol">接口协议</label><select name="protocol" id="f-protocol">${[
        ['responses', 'Responses API'],
        ['gemini', 'Gemini generateContent'],
        ['chat-completions', 'Chat Completions 兼容接口'],
        ['anthropic-messages', 'Anthropic Messages 接口']
      ]
        .map(
          ([v, l]) => `<option value="${v}" ${c.config.protocol === v ? 'selected' : ''}>${l}</option>`
        )
        .join(
          ''
        )}</select><span class="help">需要与所连接服务支持的协议一致。</span></div>${field('API 密钥', 'apiKey', '', 'password', c.hasKey ? '已保存密钥；留空保留原密钥。' : '尚未保存密钥。本机免密网关可留空。')}</div><p class="muted small">${hasDsh(c) ? '这里的模型配置用于后台试聊，DSH 对外回复模型仍由原运行系统配置。' : 'API 模型接入与独立 QQ 渠道接入会分别显示状态。'}</p><div class="form-actions"><button class="btn" type="button" data-action="test-connection">${icon('link')} 测试已保存连接</button><button class="btn primary" type="submit">${icon('check')} 保存配置</button></div><div id="connection-result" class="subtitle" role="status"></div></form></div>`;
      break;
    case 'memories': {
      const j = await api(p + '/memories');
      pending.memories = j.items;
      pending.memorySource = j.source;
      html = `<div class="section-heading"><div><h2>记忆档案</h2><p class="subtitle">${j.source === 'live' ? '来自当前角色的真实长期记忆。' : '只供当前角色使用，角色之间分别保存。'}</p></div><button class="btn primary" data-action="add-memory">${icon('plus')} 添加记忆</button></div><div class="search-row"><input class="search" id="memory-search" placeholder="搜索记忆内容…" aria-label="搜索记忆"></div><div class="memory-list" id="memory-list">${memoryCards(j.items)}</div>`;
      break;
    }
    case 'conversations': {
      const j = await api(p + '/conversations');
      pending.conversations = j.items;
      const chats = [...new Set(j.items.map((x) => x.chatId))];
      html = `<div class="section-heading"><div><h2>对话与试聊</h2><p class="subtitle">真实对话仅供查看；后台试聊独立保存。</p></div></div><div class="conversation-toolbar"><select id="conversation-mode" aria-label="对话模式"><option value="logs">真实对话记录</option><option value="sandbox">后台试聊</option></select><select id="conversation-chat" aria-label="选择会话"><option value="">全部会话</option>${chats.map((x) => `<option value="${e(x)}">${e(x)}</option>`).join('')}</select><input class="search" id="conversation-search" placeholder="搜索对话…" aria-label="搜索对话"></div><div class="panel"><div class="messages" id="messages">${messageList(j.items)}</div><form id="sandbox-form" class="sandbox-form" hidden><input name="text" placeholder="在这里试聊，不会发送到 QQ…" aria-label="试聊消息" maxlength="4000" required><button class="btn primary">发送 ${icon('arrow')}</button></form><p id="chat-note" class="subtitle">${hasDsh(c) ? '展示最近三个日志文件中最多 500 条记录。' : '尚未连接对外消息渠道，可以切换到后台试聊。'}</p></div>`;
      break;
    }
    case 'group': {
      const j = await api(p + '/group');
      pending.group = j;
      const groups = Object.keys(j.group.overrides || {});
      const gid = groups[0] || '',
        v = { ...j.group, ...j.group.overrides?.[gid] };
      html = `<div class="panel"><div class="panel-head"><div><h3>群聊参与策略</h3><p class="subtitle">控制她在群里主动接话的频率。保存前会展示修改内容。</p></div></div><form id="group-form"><div class="field"><label for="f-groupId">群号</label><input id="f-groupId" name="groupId" value="${e(gid)}" pattern="[0-9]{5,20}" required></div><div class="form-grid">${field('主动接话概率（0–1）', 'interjectChance', v.interjectChance ?? 0.15, 'number')}${field('插话冷却（秒）', 'cooldownSec', v.cooldownSec ?? 90, 'number')}${field('每小时插话上限', 'maxPerHour', v.maxPerHour ?? 6, 'number')}${field('最低话题相关度（0–1）', 'minRelevance', v.minRelevance ?? 0.25, 'number')}</div><p class="muted small">@、引用、连续参与和短时发言限制仍由 Aurabot 的原有策略处理。</p><div class="form-actions"><button class="btn primary">预览并保存</button></div></form></div>`;
      break;
    }
    case 'modules': {
      const u = await api(p + '/understanding');
      pending.understandingHash = u.hash;
      html = `<div class="detail-grid"><div class="panel"><div class="panel-head"><h3>群聊理解</h3><span class="tag">${u.version ? 'v' + e(u.version) : '状态未知'}</span></div><form id="understanding-form"><label class="switch-label"><input type="checkbox" name="enabled" ${u.settings?.enabled ? 'checked' : ''}> 启用群聊理解</label><label class="switch-label"><input type="checkbox" name="privateDiagnostics" ${u.settings?.privateDiagnostics !== false ? 'checked' : ''}> 记录私聊诊断（不额外调用模型）</label><div class="field"><label for="understanding-mode">工作模式</label><select name="mode" id="understanding-mode"><option value="active" ${u.settings?.mode === 'active' ? 'selected' : ''}>参与回复 · 补充对话理解</option><option value="observe" ${u.settings?.mode === 'observe' ? 'selected' : ''}>观察模式 · 只分析</option></select></div>${[
        ['成功分析', u.analyzed ?? 0],
        ['回退次数', u.fallback ?? 0],
        ['最近耗时', u.lastMs === null ? '—' : u.lastMs + ' ms'],
        ['最近错误', u.lastError || '无']
      ]
        .map(([k, v]) => `<div class="kv"><span>${k}</span><span>${e(v)}</span></div>`)
        .join(
          ''
        )}<div class="form-actions"><button class="btn primary">保存设置</button></div></form></div><div class="panel"><div class="panel-head"><h3>已接入模块</h3><span class="muted small">状态来自 DSH</span></div>${r.modules?.length ? r.modules.map((m) => `<div class="module-row"><div>${m.id === 'claude-world' ? `<a href="#character/${e(c.id)}/world">${e(m.name || m.id)} · 编辑 →</a>` : e(m.name || m.id)}<p class="small">${e(m.id)}</p></div><span class="badge ${m.running && !m.error ? 'online' : 'offline'}">${m.error ? '异常' : m.running ? (m.featureEnabled === false ? '已加载 · 功能未启用' : m.featureEnabled === true ? '功能已启用' : '已加载') : '已关闭'}</span></div>`).join('') : empty('暂时没有模块数据')}</div></div>`;
      break;
    }
    case 'history': {
      const j = await api(p + '/revisions');
      const runtime = hasDsh(c) ? await api(p + '/runtime-history') : { items: [] };
      html = `<div class="panel"><div class="panel-head"><div><h3>配置版本</h3><p class="subtitle">恢复角色资料、人格草稿与模型设置。密钥保持当前值；DSH 实际人格需到人格页另行应用。</p></div></div>${j.items.length ? `<div class="table-scroll"><table class="logs-table"><thead><tr><th>版本</th><th>保存时间</th><th></th></tr></thead><tbody>${j.items.map((x) => `<tr><td>v${x.version}</td><td>${date(x.created_at, true)}</td><td><button class="btn" data-action="restore" data-revision="${e(x.id)}" data-version="${x.version}">恢复此版本</button></td></tr>`).join('')}</tbody></table></div>` : empty('还没有历史版本', '首次修改角色配置后，旧版本将保存在这里。', 'clock')}</div>${hasDsh(c) ? runtimeHistory(runtime.items) : ''}`;
      break;
    }
    default:
      html = empty('页面不存在');
  }
  if (!active()) return;
  Object.assign(state, pending);
  body.innerHTML = html;
  bindDetail();
  const editorApi = scopedApi();
  if (state.tab === 'followup')
    bindFollowup(state.followup, { api: editorApi, path: p, showModal, modal, act, toast, navigate });
  if (state.tab === 'life')
    bindLife(state.life, { api: editorApi, path: p, showModal, modal, act, toast, navigate });
  if (state.tab === 'learning')
    bindLearning(state.learning, {
      api: editorApi,
      path: p,
      showModal,
      modal,
      act,
      toast,
      navigate,
      confirmChange,
      isActive: active
    });
  if (state.tab === 'world')
    bindWorld(state.world, { api: editorApi, path: p, confirmChange, act, toast, navigate });
}
function qqPage(data) {
  return `<div class="detail-grid"><div class="panel"><div class="panel-head"><h3>QQ 连接与恢复</h3><span class="tag">独立账号 ${e(state.character.qqAccount)}</span></div><div id="qq-health">${qqHealth(data)}</div><div class="form-actions"><button class="btn" id="qq-reconnect">${icon('refresh')} 重连 DSH</button><button class="btn primary" id="qq-login">${icon('link')} 显示登录二维码</button></div><p class="subtitle" id="qq-action-status" role="status">页面会自动检查状态；登录失效时需要手机扫码确认。</p></div><div class="panel"><div class="panel-head"><h3>手机扫码登录</h3><span class="muted small">自动刷新 · 扫码后暂停</span></div><div class="qq-qr" id="qq-qr">${empty('点击“显示登录二维码”开始', '请使用当前角色自己的手机 QQ 账号确认。', 'link')}</div><p class="subtitle">二维码只在当前管理页面展示，不写入日志或配置历史。</p></div></div>`;
}
function qqHealth({ qq, runtime }) {
  const phases = {
    waiting_qrcode: '等待扫码',
    qrcode_scanned: '已扫码，等待确认',
    initializing: '登录初始化中',
    ready: 'QQ 已就绪',
    reconnecting: '登录服务正在恢复',
    offline: 'QQ 已离线',
    unavailable: '网关管理不可达'
  };
  const title = qq.wrongAccount
    ? '当前账号不匹配'
    : !qq.available
      ? '无法读取 QQ 登录状态'
      : !qq.isLogin || !qq.coreReady
        ? phases[qq.phase] || '等待手机登录'
        : runtime.qqState === 'connected' && runtime.account === qq.expectedAccount
          ? 'QQ 与 DSH 连接正常'
          : 'QQ 已登录，DSH 等待重连';
  return `<div class="notice ${qq.isLogin && qq.coreReady && !qq.wrongAccount ? 'good' : ''}">${e(title)}</div>${[
    ['应登录账号', qq.expectedAccount],
    ['当前 QQ 账号', qq.account || '未登录'],
    ['登录阶段', phases[qq.phase] || qq.phase],
    ['DSH 连接', runtime.qqState === 'connected' ? '已连接' : '未连接'],
    ['状态说明', qq.error || runtime.connectionProblem || '正常'],
    ['检查时间', date(qq.checkedAt, true)]
  ]
    .map(([k, v]) => `<div class="kv"><span>${k}</span><span>${e(v)}</span></div>`)
    .join('')}`;
}
function bindQq() {
  const api = scopedApi();
  const token = state.render,
    p = '/characters/' + encodeURIComponent(state.character.id);
  let cancelled = false,
    timer,
    loginActive = false,
    lastRefresh = 0,
    refreshing = false,
    reconnecting = false,
    attached = false;
  const active = () => !cancelled && state.render === token;
  state.pageCleanup = () => {
    cancelled = true;
    clearTimeout(timer);
  };
  const message = (text) => {
    if (active()) document.querySelector('#qq-action-status').textContent = text;
  };
  async function reconnect() {
    if (reconnecting) return;
    reconnecting = true;
    try {
      await api(p + '/qq/reconnect', { method: 'POST', data: {} });
      if (!active()) return;
      message('QQ 与 DSH 已连接，可以回到 QQ 中测试回复。');
      attached = true;
      toast('QQ 连接已恢复');
    } catch (err) {
      if (active() && !err.staleUiResponse) {
        message(err.message);
        toast(err.message, true);
      }
    } finally {
      reconnecting = false;
    }
  }
  async function refreshQr() {
    if (refreshing || !active()) return;
    refreshing = true;
    try {
      const data = await api(p + '/qq/qr', { method: 'POST', data: { refresh: true } });
      if (!active()) return;
      lastRefresh = Date.now();
      if (data.image)
        document.querySelector('#qq-qr').innerHTML =
          `<img src="${e(data.image)}" width="280" height="280" alt="当前角色 QQ 登录二维码"><p class="muted small">使用账号 ${e(state.character.qqAccount)} 的手机 QQ 扫码确认</p>`;
      else message('登录状态已更新，等待 QQ 完成初始化。');
    } catch (err) {
      if (!err.staleUiResponse) message(err.message);
    } finally {
      refreshing = false;
    }
  }
  document.querySelector('#qq-login').onclick = () => {
    loginActive = true;
    refreshQr();
  };
  document.querySelector('#qq-reconnect').onclick = reconnect;
  async function poll() {
    if (!active()) return;
    try {
      const data = await api(p + '/qq');
      if (!active()) return;
      document.querySelector('#qq-health').innerHTML = qqHealth(data);
      const { qq, runtime } = data;
      document.querySelector('#qq-reconnect').disabled =
        !qq.isLogin || !qq.coreReady || qq.wrongAccount || !qq.available || reconnecting;
      document.querySelector('#qq-login').disabled =
        !qq.available ||
        qq.isLogin ||
        qq.qrLoginAccepted ||
        ['initializing', 'qrcode_scanned', 'reconnecting'].includes(qq.phase);
      if (qq.isLogin && qq.coreReady && !qq.wrongAccount) {
        document.querySelector('#qq-qr').innerHTML = empty(
          'QQ 登录成功',
          '当前账号 ' + qq.account,
          'check'
        );
        if (
          loginActive &&
          !attached &&
          !reconnecting &&
          (runtime.qqState !== 'connected' || runtime.account !== qq.expectedAccount)
        ) {
          attached = true;
          await reconnect();
        }
      } else if (
        loginActive &&
        !qq.qrLoginAccepted &&
        qq.phase === 'waiting_qrcode' &&
        Date.now() - lastRefresh >= 35000 &&
        !document.hidden
      )
        await refreshQr();
    } catch (err) {
      if (!err.staleUiResponse) message(err.message);
    } finally {
      if (active()) timer = setTimeout(poll, 3000);
    }
  }
  poll();
}
const traceOutcomes = {
  steer_unmatched: '私聊补充，未确认关联轮次',
  not_selected: '未触发回复',
  awaiting_reply: '等待回复记录',
  silent: '模型选择沉默',
  reply_generated: '回复已生成',
  unmatched_reply: '未关联到分析轮次'
};
const analysisStates = {
  private_observed: '私聊被动诊断 · 不额外调用分析模型',
  pending: '分析中',
  injected: '已补充理解',
  observed: '观察模式',
  low_confidence: '低置信度，保留原流程',
  fallback: '分析失败，已回退',
  disabled: '理解分析已关闭'
};
function diagnosticsPage(data) {
  return `<div class="section-heading"><div><h2>逐轮聊天诊断</h2><p class="subtitle">查看接话判断、理解参考与生成的回复。新记录从诊断模块启用后开始积累。</p></div><button class="btn" data-action="refresh-diagnostics">${icon('refresh')} 刷新记录</button></div><div class="notice good">理解结果是可能出错的参考。回复依据会话与输入片段关联；“回复已生成”不代表 QQ 已送达。</div><div class="conversation-toolbar"><select id="trace-type" aria-label="诊断类型"><option value="">全部记录</option><option value="turn">理解与回复</option><option value="decision">未接话判断</option><option value="reply">未关联回复</option><option value="steer">私聊插话</option></select><select id="trace-chat-kind" aria-label="聊天场景"><option value="">全部场景</option><option value="private:">私聊</option><option value="group:">群聊</option></select><input class="search" id="trace-search" aria-label="搜索诊断" placeholder="搜索原文、意图或回复…"></div><div id="trace-list">${traceCards(data.items || [], data)}</div>`;
}
function traceCards(items, data = state.diagnostics) {
  const feedback = new Map((data?.feedback || []).map((f) => [f.trace_id, f]));
  return items.length
    ? items
        .map((r) => {
          const a = r.analysis,
            f = feedback.get(r.id);
          return `<article class="panel trace-card"><div class="panel-head"><div><h3>${r.kind === 'decision' ? '群聊接话判断' : r.kind === 'reply' ? '回复记录' : r.kind === 'steer' ? '私聊补充' : r.chatId?.startsWith('private:') ? '私聊对话与回复' : '对话理解与回复'}</h3><p class="subtitle">${e(r.chatId)} · ${date(r.createdAt, true)}</p></div><span class="tag">${e(traceOutcomes[r.outcome] || r.outcome || '已记录')}</span></div>${r.decision ? `<div class="trace-decision">接话判断：${e(r.decision.reason || '未记录原因')}${r.decision.mode ? ' · ' + e(r.decision.mode) : ''}</div>` : ''}${r.analysisState ? `<p class="subtitle">${e(analysisStates[r.analysisState] || r.analysisState)}${r.analysisMs !== undefined ? ' · ' + e(r.analysisMs) + ' ms' : ''}</p>` : ''}${
            a
              ? `<div class="trace-analysis">${[
                  ['话题', a.topic],
                  ['意图', a.intent],
                  ['可能回应对象', a.target],
                  ['置信度', Math.round(a.confidence * 100) + '%'],
                  ['回应方式', a.approach],
                  ['信息缺口', a.uncertainty || '未标注']
                ]
                  .map(([k, v]) => `<div class="kv"><span>${k}</span><span>${e(v)}</span></div>`)
                  .join(
                    ''
                  )}<p class="subtitle">原话依据：${e((a.evidence || []).join('；') || '无')}</p><p class="subtitle">应避免：${e((a.avoid || []).join('；') || '无')}</p></div>`
              : ''
          }${r.error ? `<div class="notice">${e(r.error)}</div>` : ''}<details class="trace-input"><summary>查看输入原文</summary><pre>${e(r.input || '无文字输入')}</pre></details>${traceEvidence(r, state.character.id)}${r.reply ? `<div class="trace-reply"><span class="muted small">生成的回复</span><p>${e(r.reply)}</p></div>` : ''}<div class="trace-foot"><span class="muted small">${f ? '已标注：' + e(f.label) + (f.note ? ' · ' + e(f.note) : '') : '尚未标注'}</span><button class="btn" data-action="correct-trace" data-trace="${e(r.id)}">纠正并用于后续对话</button>${r.references && r.kind === 'turn' && r.analysisState !== 'private_observed' ? `<button class="btn" data-action="replay-trace" data-trace="${e(r.id)}">用当前注释重分析</button>` : ''}<button class="btn" data-action="annotate" data-trace="${e(r.id)}">${icon('edit')} 标注这轮</button></div></article>`;
        })
        .join('')
    : empty('还没有聊天诊断记录', '群里产生新对话后，点击刷新查看。', 'activity');
}
function bindDiagnostics() {
  const select = document.querySelector('#trace-type'),
    search = document.querySelector('#trace-search');
  const filter = () => {
    const q = search.value,
      kind = document.querySelector('#trace-chat-kind').value;
    document.querySelector('#trace-list').innerHTML = traceCards(
      (state.diagnostics.items || []).filter(
        (r) =>
          (!select.value || r.kind === select.value) &&
          (!kind || r.chatId.startsWith(kind)) &&
          (!q || JSON.stringify(r).includes(q))
      )
    );
  };
  select.onchange = filter;
  document.querySelector('#trace-chat-kind').onchange = filter;
  search.oninput = filter;
}
function annotate(traceId) {
  const api = scopedApi(),
    id = state.character.id;
  const existing = (state.diagnostics.feedback || []).find((f) => f.trace_id === traceId);
  showModal(
    '标注这轮对话',
    `<form id="trace-feedback-form"><div class="field"><label for="trace-label">你的判断</label><select id="trace-label" name="label">${['合理', '误解对象', '抢话', '表达刻意', '像客服', '重复回复', '串人设', '误解表情', '其他'].map((v) => `<option ${existing?.label === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div class="field"><label for="trace-note">补充说明</label><textarea id="trace-note" name="note" maxlength="1000" placeholder="例如：这是 A 在回答 B，不是在问当前角色。">${e(existing?.note || '')}</textarea></div><p class="muted small">标注保存到当前角色，供之后分析改进使用；不会自动改变人格或训练模型。</p><div class="form-actions"><button class="btn primary">保存标注</button></div></form>`
  );
  document.querySelector('#trace-feedback-form').onsubmit = (ev) => {
    ev.preventDefault();
    act(async () => {
      await api('/characters/' + encodeURIComponent(id) + '/diagnostics/feedback', {
        method: 'POST',
        data: { traceId, ...Object.fromEntries(new FormData(ev.target)) }
      });
      modal.close();
      toast('诊断标注已保存');
      await navigate();
    });
  };
}

function runtimeHistory(items) {
  return `<div class="panel panel-spaced"><div class="panel-head"><div><h3>DSH 实际配置修改</h3><p class="subtitle">人格、群策略和理解设置会先保存旧配置。撤销前会核对当前状态，避免覆盖后续修改。</p></div></div>${items.length ? `<div class="table-scroll"><table class="logs-table"><thead><tr><th>修改</th><th>结果</th><th>时间</th><th></th></tr></thead><tbody>${items.map((x) => `<tr><td>${e(x.title)}</td><td>${x.status === 'applied' ? '已应用' : '结果待核实'}</td><td class="no-wrap">${date(x.created_at, true)}</td><td><button class="btn text" data-action="view-runtime" data-change="${e(x.id)}">查看备份</button><button class="btn" data-action="restore-runtime" data-change="${e(x.id)}" ${x.status !== 'applied' ? 'disabled' : ''}>撤销此修改</button></td></tr>`).join('')}</tbody></table></div>` : empty('还没有实际配置修改', '从本版开始，通过后台修改 DSH 配置会自动保留恢复记录。', 'clock')}</div>`;
}
function memoryCards(items) {
  return items.length
    ? items
        .map(
          (m) =>
            `<article class="memory-card"><p>${e(m.text)}</p>${m.version ? `<p class="muted small">${m.reviewedAt ? '已人工纠正 · ' : ''}${e({ fact: '现实信息', interaction: '角色互动', inference: '暂时推测', promise: '待兑现约定', unspecified: '尚未分类' }[m.kind || 'unspecified'])} · ${e({ public: '公开', ordinary: '普通趣事', personal: '私人信息', confidential: '保密' }[m.policy?.level || 'ordinary'])} · ${e({ consider: '由她结合关系判断', ask: '先问当事人', never: '不转述', allow: '已明确允许分享' }[m.policy?.sharing || 'consider'])}</p>` : ''}<footer><span>${e(m.source || '角色记忆')} · ${date(m.created_at || m.createdAt || m.t || m.at, true)}</span>${m.version ? `<button data-action="edit-memory" data-memory="${e(m.id)}">纠正与转述设置</button>` : ''}<button data-action="delete-memory" data-memory="${e(m.id)}">删除</button></footer></article>`
        )
        .join('')
    : empty('还没有记忆', '可以添加真实的喜好或共同经历，帮助她慢慢了解你。', 'brain');
}
function messageList(items, character = state.character) {
  return items.length
    ? items
        .map(
          (m) =>
            `<div class="message ${m.role === 'assistant' ? 'bot' : ''}"><div class="message-avatar">${e((m.speaker || (m.role === 'assistant' ? character?.name : '你'))?.slice(0, 1) || '?')}</div><div><div class="message-name">${e(m.speaker || (m.role === 'assistant' ? character?.name : '你'))} ${m.chatId ? ' · ' + e(m.chatId) : ''}</div><div class="bubble">${e(m.text)}</div><div class="message-time">${date(m.at || m.created_at, true)}</div></div></div>`
        )
        .join('')
    : empty('这里还没有对话', '连接真实渠道后会展示记录，也可以切换到后台试聊。', 'chat');
}
function bindDetail() {
  const api = scopedApi();
  if (state.tab === 'qq') bindQq();
  if (state.tab === 'diagnostics') bindDiagnostics();
  const c = state.character,
    p = '/characters/' + encodeURIComponent(c.id);
  const persona = document.querySelector('#persona-form');
  if (persona)
    persona.onsubmit = async (ev) => {
      ev.preventDefault();
      const text = new FormData(persona).get('persona');
      if (text === state.originalPersona) return toast('人格内容没有变化');
      if (
        !(await confirmChange(
          '保存人格修改',
          hasDsh(c) ? '确认后将应用到 DSH，下一轮对话生效。' : '只修改当前角色的人格。',
          `原内容（${state.originalPersona.length} 字）：\n${state.originalPersona.slice(0, 1200)}\n\n新内容（${text.length} 字）：\n${text.slice(0, 1200)}`
        ))
      )
        return;
      await act(async () => {
        if (hasDsh(c))
          await api(p + '/persona/apply', {
            method: 'POST',
            data: { persona: text, baseHash: state.personaHash, version: c.version }
          });
        else await api(p, { method: 'PATCH', data: { persona: text, version: c.version } });
        toast('人格已保存');
        await refresh(api);
        await navigate();
      });
    };
  const connection = document.querySelector('#connection-form');
  if (connection) {
    if (hasDsh(c)) connection.elements.qqAccount.readOnly = true;
    connection.onsubmit = (ev) => {
      ev.preventDefault();
      const v = Object.fromEntries(new FormData(connection));
      act(async () => {
        await api(p, {
          method: 'PATCH',
          data: {
            version: c.version,
            name: v.name,
            summary: v.summary,
            qqAccount: v.qqAccount,
            apiKey: v.apiKey,
            config: { model: v.model, baseUrl: v.baseUrl, protocol: v.protocol }
          }
        });
        toast('角色配置已保存');
        await refresh(api);
        await navigate();
      });
    };
  }
  const ms = document.querySelector('#memory-search');
  if (ms) {
    const memories = state.memories,
      list = document.querySelector('#memory-list'),
      render = state.render;
    ms.oninput = (ev) => {
      if (
        state.render === render &&
        state.character?.id === c.id &&
        state.tab === 'memories' &&
        list.isConnected
      )
        list.innerHTML = memoryCards(memories.filter((m) => m.text.includes(ev.target.value)));
    };
  }
  const mode = document.querySelector('#conversation-mode');
  if (mode) {
    const chat = document.querySelector('#conversation-chat'),
      search = document.querySelector('#conversation-search');
    const messages = document.querySelector('#messages'),
      form = document.querySelector('#sandbox-form'),
      note = document.querySelector('#chat-note');
    const render = state.render,
      session = state.session,
      conversations = state.conversations;
    let modeGeneration = 0,
      messageRequest = 0;
    const active = () =>
      state.render === render &&
      state.character?.id === c.id &&
      state.tab === 'conversations' &&
      messages.isConnected;
    const activeSandbox = (generation, request) =>
      active() &&
      mode.value === 'sandbox' &&
      generation === modeGeneration &&
      request === messageRequest;
    const filter = () => {
      if (active())
        messages.innerHTML = messageList(
          conversations.filter(
            (m) =>
              (!chat.value || m.chatId === chat.value) &&
              (!search.value || (m.text || '').includes(search.value))
          ),
          c
        );
    };
    chat.onchange = filter;
    search.oninput = filter;
    mode.onchange = () =>
      act(async () => {
        const generation = ++modeGeneration,
          request = ++messageRequest,
          sandbox = mode.value === 'sandbox';
        chat.hidden = sandbox;
        search.hidden = sandbox;
        form.hidden = !sandbox;
        if (sandbox) {
          const j = await api(p + '/sandbox?session=' + encodeURIComponent(session));
          if (!activeSandbox(generation, request)) return;
          messages.innerHTML = messageList(j.messages, c);
          note.textContent = '独立的后台试聊：不会发送到 QQ，不执行工具，也不会自动写入长期记忆。';
        } else {
          filter();
          note.textContent = '真实渠道的对话记录，仅供查看。';
        }
      });
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const input = form.elements.text,
        text = input.value,
        button = form.querySelector('button'),
        generation = modeGeneration,
        request = ++messageRequest;
      button.disabled = true;
      try {
        await api(p + '/sandbox', { method: 'POST', data: { text, sessionId: session } });
        if (!activeSandbox(generation, request)) return;
        input.value = '';
        const j = await api(p + '/sandbox?session=' + encodeURIComponent(session));
        if (!activeSandbox(generation, request)) return;
        messages.innerHTML = messageList(j.messages, c);
        messages.scrollTop = 999999;
      } catch (err) {
        if (activeSandbox(generation, request) && !err.staleUiResponse) toast(err.message, true);
      } finally {
        button.disabled = false;
      }
    };
  }
  const gf = document.querySelector('#group-form');
  if (gf) {
    for (const name of ['interjectChance', 'minRelevance']) {
      gf.elements[name].step = '.01';
      gf.elements[name].min = 0;
      gf.elements[name].max = 1;
    }
    gf.elements.cooldownSec.min = 0;
    gf.elements.cooldownSec.max = 3600;
    gf.elements.maxPerHour.min = 0;
    gf.elements.maxPerHour.max = 1000;
    gf.onsubmit = async (ev) => {
      ev.preventDefault();
      const v = Object.fromEntries(new FormData(gf)),
        policy = Object.fromEntries(
          ['interjectChance', 'cooldownSec', 'maxPerHour', 'minRelevance'].map((k) => [k, Number(v[k])])
        );
      if (
        !(await confirmChange(
          '保存群聊策略',
          '此修改将应用到当前角色的实际群聊配置。',
          JSON.stringify({ 群号: v.groupId, 修改内容: policy }, null, 2)
        ))
      )
        return;
      await act(async () => {
        await api(p + '/group', {
          method: 'PATCH',
          data: { groupId: v.groupId, baseHash: state.group.hash, policy }
        });
        toast('群聊策略已保存');
        await refresh(api);
        await navigate();
      });
    };
  }
  const uf = document.querySelector('#understanding-form');
  if (uf)
    uf.onsubmit = (ev) => {
      ev.preventDefault();
      act(async () => {
        await api(p + '/understanding', {
          method: 'PATCH',
          data: {
            enabled: uf.elements.enabled.checked,
            mode: uf.elements.mode.value,
            privateDiagnostics: uf.elements.privateDiagnostics.checked,
            baseHash: state.understandingHash
          }
        });
        toast('群聊理解设置已保存');
        await navigate();
      });
    };
}
function auditView() {
  shell(
    `<div class="page-heading"><div><div class="eyebrow">ACTIVITY LOG</div><h1>运行日志</h1><p class="subtitle">记录通过共栖完成的管理操作，凭据内容不会写入日志。</p></div><button class="btn" data-action="refresh">${icon('refresh')} 刷新</button></div><div class="panel">${state.audit.length ? `<div class="table-scroll"><table class="logs-table"><thead><tr><th>操作</th><th>角色</th><th>详情</th><th>时间</th></tr></thead><tbody>${state.audit.map((a) => `<tr><td>${e(a.action)}</td><td>${e(label(a.character_id))}</td><td>${e(a.detail || '—')}</td><td class="no-wrap">${date(a.created_at, true)}</td></tr>`).join('')}</tbody></table></div>` : empty('尚无管理操作记录', '之后的角色修改、记忆管理和连接测试会记录在这里。', 'activity')}</div>`
  );
}
function chooser(type) {
  const memory = type === 'memories';
  shell(
    `<div class="page-heading"><div><div class="eyebrow">${memory ? 'MEMORY ARCHIVE' : 'CONVERSATIONS'}</div><h1>${memory ? '记忆档案' : '对话记录'}</h1><p class="subtitle">选择一位角色，进入她自己的${memory ? '记忆档案' : '对话空间'}。</p></div></div><div class="character-grid">${state.characters.map((c) => card(c).replaceAll(`/overview`, `/${type}`)).join('')}</div>`
  );
}
function settings() {
  const render = state.render;
  shell(
    `<div class="page-heading"><div><div class="eyebrow">WORKSPACE SETTINGS</div><h1>系统设置</h1><p class="subtitle">管理这个私人空间的访问与基础信息。</p></div></div><div class="system-grid"><div class="panel"><div class="panel-head"><h3>修改管理密码</h3></div><form id="password-form">${field('当前密码', 'oldPassword', '', 'password')}${field('新密码（至少 12 位）', 'password', '', 'password')}<div class="form-actions"><button class="btn primary">保存新密码</button></div></form></div><div class="panel"><div class="panel-head"><h3>关于共栖</h3></div>${[
      ['当前版本', '0.4.0'],
      ['角色数量', state.characters.length + ' 位'],
      ['数据保存', '服务端 SQLite'],
      ['凭据保存', '服务端加密存储'],
      ['DSH 接入', '独立运行系统适配器']
    ]
      .map(([k, v]) => `<div class="kv"><span>${k}</span><span>${e(v)}</span></div>`)
      .join(
        ''
      )}<p class="subtitle">新角色的 QQ 账号登记不会自动完成 NapCat 登录或渠道部署，实际连接状态会单独显示。</p></div></div>`
  );
  document.querySelector('#password-form').onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target,
      data = Object.fromEntries(new FormData(f));
    act(async () => {
      const r = await api('/password', { method: 'POST', data });
      state.csrf = r.csrf;
      if (state.render !== render) return;
      f.reset();
      toast('管理密码已修改，其他登录已失效');
    });
  };
}
async function navigate() {
  state.pageCleanup?.();
  state.pageCleanup = null;
  const token = ++state.render,
    previousBody = document.querySelector('#detail-body');
  if (previousBody) previousBody.innerHTML = '<div class="loading">正在读取角色数据…</div>';
  const parts = location.hash.slice(1).split('/');
  state.route = parts[0] || 'overview';
  try {
    if (state.route === 'character') {
      state.id = parts[1];
      state.tab = parts[2] || 'overview';
      const j = await api('/characters/' + encodeURIComponent(state.id));
      if (token !== state.render) return;
      state.character = j.character;
      state.runtime = j.runtime;
      detailFrame();
      try {
        await detailContent(token);
      } catch (err) {
        if (token === state.render)
          document.querySelector('#detail-body').innerHTML =
            `<div class="panel">${empty(err.message, '连接恢复后可点击重试。', 'server')}<div class="form-actions"><button class="btn" data-action="retry">${icon('refresh')} 重试</button></div></div>`;
      }
    } else if (state.route === 'overview') {
      overview();
      startOverviewPolling();
    } else if (state.route === 'characters') characters();
    else if (state.route === 'audit') auditView();
    else if (state.route === 'settings') settings();
    else if (['memories', 'conversations'].includes(state.route)) chooser(state.route);
    else overview();
  } catch (err) {
    if (token === state.render) {
      if (previousBody?.isConnected)
        previousBody.innerHTML = `<div class="panel">${empty(err.message, '请重试或重新选择角色。', 'server')}<button class="btn" data-action="retry">重试</button></div>`;
      toast(err.message, true);
    }
  }
}
async function act(fn) {
  try {
    await fn();
  } catch (err) {
    if (!err.staleUiResponse) toast(err.message, true);
  }
}
async function action(name, button) {
  const api = scopedApi();
  const c = state.character,
    p = c ? '/characters/' + encodeURIComponent(c.id) : '',
    render = state.render,
    owner = document.querySelector('#detail-body');
  const active = () =>
    state.render === render &&
    state.character?.id === c?.id &&
    owner?.isConnected &&
    document.querySelector('#detail-body') === owner;
  switch (name) {
    case 'close-modal':
      modal.close();
      break;
    case 'mobile-menu':
      document.querySelector('.sidebar').classList.toggle('mobile-open');
      break;
    case 'logout':
      state.pageCleanup?.();
      state.pageCleanup = null;
      await api('/logout', { method: 'POST', data: {} });
      state.csrf = '';
      authView();
      break;
    case 'refresh':
      button.disabled = true;
      await refresh(api);
      await navigate();
      toast('状态已刷新');
      break;
    case 'retry':
      await navigate();
      break;
    case 'refresh-diagnostics':
      await navigate();
      break;
    case 'create':
      showModal(
        '迎接一位新成员',
        `<form id="create-form">${field('角色名称', 'name', '', 'text', '名称可以随时修改。')}<div class="field"><label for="create-provider">模型服务</label><select name="provider" id="create-provider"><option value="gemini">Google Gemini</option><option value="grok">xAI Grok</option><option value="openai">OpenAI</option><option value="claude">Claude · 兼容网关</option><option value="compatible">其他兼容 API</option></select></div>${field('一句话介绍', 'summary')}<div class="form-actions"><button class="btn" type="button" data-action="close-modal">取消</button><button class="btn primary">创建角色空间</button></div></form>`
      );
      document.querySelector('#create-form').onsubmit = (ev) => {
        ev.preventDefault();
        act(async () => {
          const j = await api('/characters', {
            method: 'POST',
            data: Object.fromEntries(new FormData(ev.target))
          });
          modal.close();
          await refresh(api);
          location.hash = '#character/' + j.character.id + '/connection';
          toast('新的角色空间已建立');
        });
      };
      break;
    case 'test-connection': {
      const render = state.render,
        node = document.querySelector('#connection-result');
      const request = (node.connectionRequest = (node.connectionRequest || 0) + 1);
      const active = () =>
        state.render === render &&
        state.character?.id === c.id &&
        state.tab === 'connection' &&
        node.isConnected &&
        document.querySelector('#connection-result') === node &&
        node.connectionRequest === request;
      button.disabled = true;
      try {
        const j = await api(p + '/test-connection', { method: 'POST', data: {} });
        if (!active()) return;
        node.textContent = j.message + ' · ' + j.ms + ' ms';
        toast(j.ok ? '连接检查通过' : j.message, !j.ok);
      } catch (err) {
        if (active() && !err.staleUiResponse) toast(err.message, true);
      } finally {
        if (node.connectionRequest === request) button.disabled = false;
      }
      break;
    }
    case 'edit-memory':
      editMemory(
        state.memories.find((m) => String(m.id) === button.dataset.memory),
        { api, path: p, showModal, modal, act, toast, navigate }
      );
      break;
    case 'add-memory':
      showModal(
        '添加一条记忆',
        `<form id="memory-form"><div class="field"><label for="new-memory">值得记住的事</label><textarea id="new-memory" name="text" maxlength="${state.memorySource === 'live' ? 200 : 4000}" placeholder="例如：Kira 喜欢晚上聊游戏，但工作时希望少被打扰。" required></textarea><span class="help">只保存真实内容，这条记忆仅归属于 ${e(c.name)}。</span></div><div class="form-actions"><button type="button" class="btn" data-action="close-modal">取消</button><button class="btn primary">保存记忆</button></div></form>`
      );
      document.querySelector('#memory-form').onsubmit = (ev) => {
        ev.preventDefault();
        act(async () => {
          await api(p + '/memories', {
            method: 'POST',
            data: Object.fromEntries(new FormData(ev.target))
          });
          modal.close();
          toast('记忆已保存');
          await navigate();
        });
      };
      break;
    case 'delete-memory': {
      const m = state.memories.find((x) => String(x.id) === button.dataset.memory);
      if (
        !(await confirmChange(
          '删除这条记忆',
          '确认后会从当前角色的记忆中删除。',
          m?.text || button.dataset.memory
        ))
      )
        return;
      await api(p + '/memories/' + encodeURIComponent(button.dataset.memory), {
        method: 'DELETE',
        data: {}
      });
      toast('记忆已删除');
      await navigate();
      break;
    }
    case 'correct-trace':
    case 'replay-trace': {
      const request = (owner.traceRequest = (owner.traceRequest || 0) + 1);
      await traceAction(name, button.dataset.trace, {
        data: state.diagnostics,
        id: c.id,
        api,
        showModal,
        modal,
        act,
        toast,
        navigate,
        isActive: () => active() && owner.traceRequest === request
      });
      break;
    }
    case 'annotate':
      annotate(button.dataset.trace);
      break;
    case 'view-runtime': {
      const { item } = await api(p + '/runtime-history/' + encodeURIComponent(button.dataset.change));
      if (!active()) return;
      showModal(
        '运行配置备份',
        `<p class="modal-note">${e(item.title)} · ${item.status === 'applied' ? '已核对运行结果' : '修改结果待核实'}</p><pre class="diff">${e('修改前：\n' + JSON.stringify(item.before, null, 2) + '\n\n提交内容：\n' + JSON.stringify(item.after, null, 2))}</pre><div class="form-actions"><button class="btn" data-action="close-modal">关闭</button></div>`
      );
      break;
    }
    case 'restore-runtime': {
      const { item } = await api(p + '/runtime-history/' + encodeURIComponent(button.dataset.change));
      if (!active()) return;
      if (
        !(await confirmChange(
          '撤销 DSH 实际配置修改',
          '将恢复这次修改前的实际运行配置。若配置已被再次修改，后台会停止撤销。',
          JSON.stringify(item.before, null, 2)
        ))
      )
        return;
      await api(p + '/runtime-restore', { method: 'POST', data: { changeId: item.id } });
      toast('实际配置已恢复');
      await refresh(api);
      await navigate();
      break;
    }
    case 'restore':
      if (
        !(await confirmChange(
          '恢复历史配置',
          '恢复角色资料、模型设置和人格草稿。密钥保持当前值；DSH 当前人格不会自动被替换。',
          '恢复到 v' + button.dataset.version
        ))
      )
        return;
      await api(p + '/restore', {
        method: 'POST',
        data: { revisionId: button.dataset.revision, version: c.version }
      });
      toast('历史配置已恢复');
      await refresh(api);
      await navigate();
      break;
  }
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-action]');
  if (b) {
    ev.preventDefault();
    act(() => action(b.dataset.action, b));
  }
  const f = ev.target.closest('[data-filter]');
  if (f) {
    state.filter = f.dataset.filter;
    overview();
  }
});
modal.addEventListener('click', (ev) => {
  if (ev.target === modal) {
    const rect = modal.getBoundingClientRect();
    if (
      ev.clientX < rect.left ||
      ev.clientX > rect.right ||
      ev.clientY < rect.top ||
      ev.clientY > rect.bottom
    )
      modal.close();
  }
});
window.addEventListener('hashchange', () => {
  if (state.csrf) navigate();
});
async function boot() {
  try {
    const auth = await api('/auth');
    if (!auth.authenticated) return authView(auth.needsSetup);
    state.csrf = auth.csrf;
    await refresh();
    await navigate();
  } catch (err) {
    app.innerHTML = `<div class="initial-loading">无法打开管理台：${e(err.message)}</div>`;
  }
}
boot();
