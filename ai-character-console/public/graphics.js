const paths = {
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  users:
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M16 3a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  chat: 'M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z',
  brain: 'M9 18h6 M9 21h6 M8.5 14a6 6 0 1 1 7 0L15 17H9z M12 3V1 M4 5 2 3 M20 5l2-2',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  settings: 'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  plus: 'M12 5v14 M5 12h14',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  back: 'M19 12H5 M11 6l-6 6 6 6',
  chevron: 'M9 5l7 7-7 7',
  down: 'M6 9l6 6 6-6',
  shield: 'M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7z M8 12l3 3 5-6',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3',
  leaf: 'M20 3C9 2 3 6 3 12c0 5 4 8 8 7 6-1 9-8 9-16z M5 18 15 8',
  refresh: 'M20 7v5h-5 M4 17v-5h5 M5.5 8a7 7 0 0 1 11.6-3L20 8 M4 16l2.9 3a7 7 0 0 0 11.6-3',
  logout: 'M9 5H4v14h5 M13 7l5 5-5 5 M8 12h12',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  server: 'M3 3h18v7H3z M3 14h18v7H3z M7 6.5h.01 M7 17.5h.01',
  link: 'M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-2',
  book: 'M4 3h7v17H4z M13 3h7v17h-7z',
  menu: 'M3 6h18 M3 12h18 M3 18h18',
  check: 'M5 12l4 4L19 6',
  edit: 'M15 4l5 5 M4 20l4-1L21 6l-5-5L3 14z',
  search: 'M21 21l-5-5 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0'
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name] || paths.grid}"/></svg>`;
const e = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const logo = `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M16 37c0-12 9-21 21-21 0 12-9 21-21 21Zm10 11c0-12 9-21 21-21 0 12-9 21-21 21Z" fill="#c2edc3"/></svg>`;
const brand = `<div class="brand"><div class="brandmark">${logo}</div><div><div class="brand-name">共栖</div><div class="brand-sub">COHABIT CONSOLE</div></div></div>`;
const heroArt = `<div class="hero-art" aria-hidden="true"><svg viewBox="0 0 260 145"><ellipse cx="133" cy="131" rx="100" ry="9" fill="#dbe6d8"/><path d="M37 128c-5-27-17-48-9-71 22 10 29 34 26 61 M56 128c1-30 5-58 30-70 5 25-8 46-21 65" fill="#b0c6a8"/><path d="M42 124 30 68 M59 123l21-55" stroke="#94b08f" fill="none"/><rect x="91" y="48" width="70" height="78" rx="16" fill="#f8faf4" stroke="#ccdcca"/><path d="M110 48V35h32v13" stroke="#9eb798" stroke-width="3" fill="none"/><rect x="105" y="67" width="42" height="25" rx="8" fill="#d5e5cd"/><circle cx="118" cy="79" r="3" fill="#6f8a64"/><circle cx="135" cy="79" r="3" fill="#6f8a64"/><path d="M119 103q8 7 16 0" stroke="#96ae89" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M89 78c-14-2-15 26 0 25 M164 78c14-2 15 26 0 25" stroke="#c1d2b9" stroke-width="8" fill="none" stroke-linecap="round"/><path d="M102 126v7 M149 126v7" stroke="#9cb78f" stroke-width="9" stroke-linecap="round"/><path d="M178 112c-5-22 3-44 23-48 1 21-5 37-17 48 M189 124c4-28 17-45 35-42-3 21-15 34-30 41" fill="#c2d4b4"/><path d="M181 124l14-48 M188 127l27-35" stroke="#a2bc95" fill="none"/><path d="M202 32v14 M195 39h14 M68 27v8 M64 31h8" stroke="#b3c6a8" stroke-width="2"/><circle cx="180" cy="22" r="3" fill="#c5d5bd"/><circle cx="45" cy="37" r="2" fill="#c5d5bd"/></svg></div>`;
function avatar(c, large = false) {
  let shape =
    c.id === 'dafeiyu'
      ? '<path d="M7 18c-4-3-4-8 0-9 2 0 3 2 3 4 4-5 14-5 17 1 1 7-7 11-13 7l-4 4-1-7z" fill="currentColor" opacity=".75"/><circle cx="22" cy="15" r="1.2" fill="white"/>'
      : c.provider === 'gemini'
        ? '<path d="M16 2c1 8 6 13 14 14-8 1-13 6-14 14C15 22 10 17 2 16 10 15 15 10 16 2z" fill="currentColor"/>'
        : c.provider === 'claude'
          ? '<path d="M16 3v7 M16 22v7 M3 16h7 M22 16h7 M6 6l5 5 M21 21l5 5 M6 26l5-5 M21 11l5-5 M10 4l3 7 M19 21l3 7 M4 22l7-3 M21 13l7-3" stroke-width="2"/>'
          : c.provider === 'grok'
            ? '<path d="m8 25 16-18 M7 8h5l13 17h-5z" stroke-width="2"/>'
            : c.provider === 'openai'
              ? '<path d="M16 5c9-6 16 5 9 10 7 7-3 16-10 9-8 7-16-4-9-10-5-8 5-15 11-8Z M10 12l7-4 6 5v8l-8 4-6-5z M10 12l7 4 6-3 M17 16v8"/>'
              : '<circle cx="16" cy="16" r="10"/><path d="M16 9v14 M9 16h14"/>';
  return `<div class="avatar ${e(c.color)} ${large ? 'large' : ''}"><svg viewBox="0 0 32 32" aria-hidden="true">${shape}</svg></div>`;
}

export { icon, e, brand, heroArt, avatar };
