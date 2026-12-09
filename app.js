const $ = (s) => document.querySelector(s);
const PER_PAGE = 12;
const ROW_Y = [14, 24, 24, 14];
const TOKEN_KEY = 'manito_user_token';

let META = null;
let me = null;
let board = null;
let page = 0;
let realtimeSource = null;

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2200);
}

function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}
function setToken(token) {
  localStorage.setItem(TOKEN_KEY, token);
}
function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, {
    ...opts,
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || '오류가 발생했어요.'), { status: res.status });
  return data;
}

function envelopeEl(color, stamp) {
  const e = document.createElement('div');
  e.className = `envelope c-${color}`;
  e.innerHTML = `<span class="stamp"></span><span class="seal"></span>`;
  e.querySelector('.stamp').textContent = stamp;
  return e;
}
function show(view) {
  document.querySelectorAll('.view').forEach((v) => (v.hidden = v.id !== `view-${view}`));
}
function setTheme(t) {
  document.body.className = `theme-${t}`;
}
function dday(dateStr) {
  const target = new Date(`${dateStr}T00:00:00+09:00`).getTime();
  return Math.ceil((target - Date.now()) / 86400000);
}
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

(function snow() {
  const box = $('#snow');
  for (let i = 0; i < 40; i++) {
    const f = document.createElement('span');
    f.className = 'flake';
    f.textContent = Math.random() < 0.5 ? '❄' : '•';
    f.style.left = `${Math.random() * 100}%`;
    f.style.fontSize = `${8 + Math.random() * 14}px`;
    f.style.animationDuration = `${7 + Math.random() * 10}s`;
    f.style.animationDelay = `${-Math.random() * 15}s`;
    f.style.setProperty('--drift', `${(Math.random() - 0.5) * 120}px`);
    box.appendChild(f);
  }
})();

function go(path) {
  history.pushState(null, '', path);
  route();
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    /* ignore */
  }
  if (realtimeSource) {
    realtimeSource.close();
    realtimeSource = null;
  }
  clearToken();
  me = null;
  board = null;
  setTheme('night');
  go('/');
  toast('로그아웃했어요.');
}

// ---------- home ----------
function initHome() {
  show('home');
  document.title = '마니또 우편함 💌';
  const form = $('#login-form');
  form.revealAt.value = META.defaultReveal;
  form.querySelectorAll('input[name=theme]').forEach((r) =>
    r.addEventListener('change', () => setTheme(r.value))
  );
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: fd });
      setToken(data.token);
      me = data.user;
      toast(data.created ? '우편함이 만들어졌어요! 🎁' : '어서 오세요! 🎅');
      go('/');
      startRealtime();
    } catch (err) {
      toast(err.message);
    }
  };
}

// ---------- lobby ----------
async function loadLobby() {
  try {
    const data = await api('/api/mailboxes');
    me = data.me;
    setTheme(me.theme);
    document.title = '참여자 우편함 💌';
    $('#me-name').textContent = me.name;
    const list = $('#mailbox-list');
    list.innerHTML = '';
    for (const box of data.mailboxes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mailbox-card' + (box.isMine ? ' mine' : '');
      btn.innerHTML = `
        <span class="mb-icon">${box.isMine ? '🏠' : '📮'}</span>
        <span class="mb-body">
          <span class="mb-name">${escapeHtml(box.name)}${box.isMine ? ' <em>나</em>' : ''}</span>
          <span class="mb-meta">${box.letterCount}통의 편지 · 공개 ${box.revealAt}</span>
        </span>
        <span class="mb-arrow">›</span>
      `;
      btn.onclick = () => go(`/b/${box.id}`);
      list.appendChild(btn);
    }
    show('lobby');
  } catch (err) {
    if (err.status === 401) {
      clearToken();
      initHome();
      return;
    }
    toast(err.message);
  }
}

// ---------- board ----------
async function loadBoard(id) {
  try {
    board = await api(`/api/mailboxes/${id}`);
  } catch (err) {
    if (err.status === 401) {
      clearToken();
      initHome();
      return;
    }
    return show('404');
  }
  page = 0;
  setTheme(board.theme);
  document.title = `${board.name}님의 마니또 우편함 💌`;
  $('#owner-name').textContent = board.name;
  const n = board.letters.length;
  $('#letter-count').textContent = n
    ? `${n}통의 마니또 편지가 도착했어요!`
    : '아직 도착한 편지가 없어요.';
  const d = dday(board.revealAt);
  $('#dday').textContent = board.revealed
    ? '🎉 편지를 열어볼 수 있어요!'
    : `🔒 편지 공개까지 D-${d} (${board.revealAt})`;
  $('#other-actions').hidden = board.isMine;
  $('#owner-actions').hidden = !board.isMine;
  $('#owner-hint').textContent = board.revealed
    ? '봉투를 눌러 편지를 읽어보세요.'
    : '내 편지는 공개일 이후에 열어볼 수 있어요.';
  renderGarland();
  show('board');
}

function renderGarland() {
  const pages = Math.max(1, Math.ceil(board.letters.length / PER_PAGE));
  page = Math.min(page, pages - 1);
  const slice = board.letters.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
  const g = $('#garland');
  g.innerHTML = '';
  for (let r = 0; r < 3; r++) {
    const row = document.createElement('div');
    row.className = 'row';
    const bulbs = [0.06, 0.25, 0.5, 0.75, 0.94]
      .map((t, i) => {
        const x = t * 400;
        const y = (1 - t) ** 2 * 5 + 2 * t * (1 - t) * 45 + t ** 2 * 5;
        const c = ['#ff6b6b', '#ffd93d', '#6bcB77', '#4d96ff', '#ff8fd8'][(i + r) % 5];
        return `<circle class="bulb" cx="${x}" cy="${y + 4}" r="5" fill="${c}" style="animation-delay:${-(i * 0.3 + r * 0.5)}s"/>`;
      })
      .join('');
    row.innerHTML = `<svg viewBox="0 0 400 40" preserveAspectRatio="none"><path class="wire" d="M0 5 Q200 45 400 5"/>${bulbs}</svg>`;
    for (let c = 0; c < 4; c++) {
      const letter = slice[r * 4 + c];
      const slot = document.createElement('div');
      slot.className = 'slot' + (letter ? '' : ' empty');
      slot.style.left = `${c * 25}%`;
      slot.style.top = `${ROW_Y[c]}px`;
      const btn = document.createElement('button');
      btn.innerHTML = '<span class="pin"></span>';
      if (letter) {
        btn.appendChild(envelopeEl(letter.color, letter.stamp));
        const lb = document.createElement('span');
        lb.className = 'label';
        lb.textContent = letter.label || '익명';
        btn.appendChild(lb);
        btn.onclick = () => openLetter(letter);
        btn.title = '익명 편지';
      } else {
        btn.appendChild(envelopeEl('white', ''));
        btn.tabIndex = -1;
        btn.style.cursor = 'default';
      }
      slot.appendChild(btn);
      row.appendChild(slot);
    }
    g.appendChild(row);
  }
  $('#prev').disabled = page === 0;
  $('#next').disabled = page >= pages - 1;
  $('#page-info').textContent = `${page + 1} / ${pages}`;
}

async function openLetter(meta) {
  if (!board.isMine) return toast('편지는 우편함 주인만 읽을 수 있어요 🤫');
  if (!board.revealed) return toast(`${board.revealAt}에 열어볼 수 있어요! 🔒`);
  try {
    const l = await api(`/api/mailboxes/${board.id}/letters/${meta.id}`);
    $('#read-stamp').textContent = l.stamp;
    $('#read-to').textContent = board.name;
    $('#read-body').textContent = l.content;
    $('#read-from').textContent = l.from;
    $('#read-dialog').showModal();
  } catch (err) {
    toast(err.message);
  }
}

const draft = { color: 'red', stamp: '🎄' };
function renderPicker() {
  const cp = $('#color-pick');
  cp.innerHTML = '';
  META.colors.forEach((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `c-${c}` + (draft.color === c ? ' on' : '');
    b.onclick = () => {
      draft.color = c;
      renderPicker();
    };
    cp.appendChild(b);
  });
  const sp = $('#stamp-pick');
  sp.innerHTML = '';
  META.stamps.forEach((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = s;
    b.className = draft.stamp === s ? 'on' : '';
    b.onclick = () => {
      draft.stamp = s;
      renderPicker();
    };
    sp.appendChild(b);
  });
  const pv = $('#env-preview');
  pv.replaceWith(Object.assign(envelopeEl(draft.color, draft.stamp), { id: 'env-preview' }));
}
function setStep(n) {
  document.querySelectorAll('#write-form .step').forEach((s) => (s.hidden = s.dataset.step !== String(n)));
}

function bindUI() {
  $('#prev').onclick = () => {
    page--;
    renderGarland();
  };
  $('#next').onclick = () => {
    page++;
    renderGarland();
  };

  const back = () => go('/');
  $('#btn-back').onclick = back;
  $('#btn-back-2').onclick = back;
  $('#btn-back-3').onclick = back;
  $('#btn-404-home').onclick = back;

  $('#btn-write').onclick = () => {
    setStep(1);
    renderPicker();
    $('#write-dialog').showModal();
  };
  $('#to-step2').onclick = () => setStep(2);
  $('#to-step1').onclick = () => setStep(1);

  const wf = $('#write-form');
  wf.content.oninput = () => ($('#char-count').textContent = wf.content.value.length);
  wf.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api(`/api/mailboxes/${board.id}/letters`, {
        method: 'POST',
        body: { ...draft, content: wf.content.value },
      });
      wf.reset();
      $('#char-count').textContent = 0;
      $('#write-dialog').close();
      toast('편지가 우편함에 쏙! 💌');
      page = 1e9;
      await loadBoard(board.id);
    } catch (err) {
      toast(err.message);
    }
  };

  $('#btn-logout').onclick = logout;
  $('#btn-logout-lobby').onclick = logout;
  document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()));
}

async function route() {
  const m = location.pathname.match(/^\/b\/([\w-]+)/);
  if (!getToken()) {
    if (m) history.replaceState(null, '', '/');
    initHome();
    return;
  }
  try {
    if (!me) {
      const data = await api('/api/me');
      me = data.user;
    }
  } catch {
    clearToken();
    initHome();
    return;
  }
  if (m) await loadBoard(m[1]);
  else await loadLobby();
}

function startRealtime() {
  if (!getToken()) return;
  if (realtimeSource) realtimeSource.close();

  realtimeSource = new EventSource(`/api/events?token=${encodeURIComponent(getToken())}`);
  realtimeSource.onmessage = async (event) => {
    const message = JSON.parse(event.data);
    if (message.type !== 'mailbox-updated') return;

    const m = location.pathname.match(/^\/b\/([\w-]+)/);
    if (m) await loadBoard(m[1]);
    else if (getToken()) await loadLobby();
  };
}

(async function main() {
  bindUI();
  META = await api('/api/meta');
  window.addEventListener('popstate', route);
  await route();
  startRealtime();
})();
