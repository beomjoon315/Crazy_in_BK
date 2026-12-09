const $ = (s) => document.querySelector(s);
const TOKEN_KEY = 'manito_admin_token';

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

function show(view) {
  document.querySelectorAll('.view').forEach((v) => (v.hidden = v.id !== `view-${view}`));
}

function fmtDate(s) {
  if (!s) return '';
  // SQLite datetime → 읽기 쉬운 형태
  return s.replace('T', ' ').slice(0, 16);
}

(function snow() {
  const box = $('#snow');
  for (let i = 0; i < 30; i++) {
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

let allLetters = [];
let searchTimer = null;

function renderList(q = '') {
  const needle = q.trim().toLowerCase();
  const filtered = !needle
    ? allLetters
    : allLetters.filter(
        (l) =>
          l.sender.toLowerCase().includes(needle) ||
          l.recipient.toLowerCase().includes(needle) ||
          l.boardId.toLowerCase().includes(needle) ||
          l.content.toLowerCase().includes(needle)
      );

  $('#dash-count').textContent = `${filtered.length}통의 편지${needle ? ' (검색 결과)' : ''}`;
  const list = $('#letter-list');
  list.innerHTML = '';
  $('#empty').hidden = filtered.length > 0;

  for (const l of filtered) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'letter-row';
    row.innerHTML = `
      <span class="stamp-mini">${l.stamp}</span>
      <span class="route-text"><b>${escapeHtml(l.sender)}</b> → <b>${escapeHtml(l.recipient)}</b></span>
      <span class="preview-text">${escapeHtml(l.content.slice(0, 48))}${l.content.length > 48 ? '…' : ''}</span>
      <span class="when">${fmtDate(l.createdAt)}</span>
    `;
    row.onclick = () => openDetail(l);
    list.appendChild(row);
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function openDetail(l) {
  $('#d-sender').textContent = l.sender;
  $('#d-recipient').textContent = l.recipient;
  $('#d-stamp').textContent = l.stamp;
  $('#d-date').textContent = fmtDate(l.createdAt);
  const a = $('#d-board');
  a.textContent = `우편함 ${l.boardId}`;
  a.href = `/b/${l.boardId}`;
  $('#d-body').textContent = l.content;
  $('#detail-dialog').showModal();
}

async function loadLetters() {
  const data = await api('/api/admin/letters');
  allLetters = data.letters;
  renderList($('#search').value);
}

async function refreshBackup() {
  const s = await api('/api/admin/backup');
  $('#backup-status').textContent = s.savedAt
    ? `자동 백업됨 · 회원 ${s.users}명 · 편지 ${s.letters}통 · ${fmtDate(s.savedAt)}`
    : '아직 백업이 없어요. 회원·편지·관리자 정보가 바뀌면 자동으로 저장됩니다.';
}

function showGate({ hasPassword }) {
  show('gate');
  $('#setup-form').hidden = hasPassword;
  $('#login-form').hidden = !hasPassword;
  $('#gate-sub').innerHTML = hasPassword
    ? '편지 발신·수신 <b>실명</b>을 확인하려면<br />관리자 비밀번호가 필요해요.'
    : '아직 관리자 비밀번호가 없어요.<br />아래에서 처음 비밀번호를 설정해 주세요.';
}

async function enterDash() {
  show('dash');
  try {
    await loadLetters();
    await refreshBackup();
  } catch (err) {
    if (err.status === 403) {
      clearToken();
      const status = await api('/api/admin/status');
      showGate(status);
      toast('다시 로그인해 주세요.');
      return;
    }
    toast(err.message);
  }
}

function initForms() {
  $('#setup-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const password = String(fd.get('password') || '');
    const password2 = String(fd.get('password2') || '');
    if (password !== password2) return toast('비밀번호 확인이 일치하지 않아요.');
    try {
      const { token } = await api('/api/admin/setup', { method: 'POST', body: { password } });
      setToken(token);
      e.target.reset();
      toast('관리자 비밀번호를 설정했어요.');
      enterDash();
    } catch (err) {
      toast(err.message);
    }
  };

  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const password = e.target.password.value;
    try {
      const { token } = await api('/api/admin/login', { method: 'POST', body: { password } });
      setToken(token);
      e.target.reset();
      toast('관리자로 로그인했어요.');
      enterDash();
    } catch (err) {
      toast(err.message);
    }
  };

  $('#search').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderList($('#search').value), 150);
  };

  $('#btn-logout').onclick = async () => {
    try {
      await api('/api/admin/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    clearToken();
    const status = await api('/api/admin/status');
    showGate(status);
    toast('로그아웃했어요.');
  };

  $('#btn-backup').onclick = async () => {
    try {
      const res = await fetch('/api/admin/backup/download', {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || '백업을 받지 못했어요.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'manito-backup.json';
      a.click();
      URL.revokeObjectURL(url);
      toast('백업 파일을 저장했어요. 비밀번호 해시가 들어 있으니 따로 보관해 주세요.');
      await refreshBackup();
    } catch (err) {
      toast(err.message);
    }
  };

  $('#btn-pw').onclick = () => $('#pw-dialog').showModal();
  $('#pw-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const currentPassword = String(fd.get('currentPassword') || '');
    const newPassword = String(fd.get('newPassword') || '');
    const newPassword2 = String(fd.get('newPassword2') || '');
    if (newPassword !== newPassword2) return toast('새 비밀번호 확인이 일치하지 않아요.');
    try {
      const { token } = await api('/api/admin/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setToken(token);
      e.target.reset();
      $('#pw-dialog').close();
      toast('비밀번호를 변경했어요.');
    } catch (err) {
      toast(err.message);
    }
  };

  document.querySelectorAll('[data-close]').forEach((b) => {
    b.onclick = () => b.closest('dialog').close();
  });
}

(async function main() {
  initForms();
  try {
    const status = await api('/api/admin/status');
    if (status.authenticated) enterDash();
    else showGate(status);
  } catch {
    showGate({ hasPassword: false });
    toast('서버에 연결하지 못했어요.');
  }
})();
