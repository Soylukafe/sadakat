import { mountAdisyon } from './adisyon.js?v=52';

const main = document.querySelector('main');
const signin = document.querySelector('.signin');
const loginForm = document.querySelector('#admin-login');
const loginFields = loginForm.querySelector('fieldset');
const loginStatus = document.querySelector('#connection-status');
const workspaceTemplate = document.querySelector('#admin-workspace');
const numberFormat = new Intl.NumberFormat('tr-TR');
const dateFormat = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
const SUPABASE_URL = 'https://fglibzulglsjdfsxmvsw.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Cd3NFMDCIB1r5ZTkr9jzsw_4jqCrHuM'; // Herkese açık anahtar, gizli değildir.
const sessionKey = 'soylu_admin_session';
const TL_PER_POINT = 10; // 10 TL = 1 puan (100 TL = 10 puan)

let workspace;
let pendingRequest = Promise.resolve();

function showStatus(element, message = '') {
  element.hidden = !message;
  element.textContent = message;
}

function api(action, fields = {}) {
  const send = () => requestAdmin(action, fields);
  // Read and write requests share cookies that Supabase rotates during a refresh.
  if (navigator.locks) return navigator.locks.request('soylu-admin-session', send);
  const result = pendingRequest.then(send);
  pendingRequest = result.catch(() => {});
  return result;
}

function failure(message, status) {
  return Object.assign(new Error(message), { status });
}

async function post(path, body, token) {
  const headers = { 'Content-Type': 'application/json', apikey: SUPABASE_KEY };
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(SUPABASE_URL + path, {
      method: 'POST', headers, cache: 'no-store', body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw failure('Bağlantı kurulamadı. İnternetinizi kontrol edin.');
  }
  return { response, data: await response.json().catch(() => null) };
}

function readSession() {
  try { return JSON.parse(localStorage.getItem(sessionKey)); } catch { return null; }
}

function saveSession(data) {
  if (!data?.access_token || !data.refresh_token) throw failure('Yönetici oturumu kurulamadı.', 424);
  const session = {
    access: data.access_token, refresh: data.refresh_token, expires: Date.now() + data.expires_in * 1000,
  };
  localStorage.setItem(sessionKey, JSON.stringify(session));
  return session;
}

async function currentToken() {
  const session = readSession();
  if (!session) throw failure('Oturum sona erdi. Yeniden giriş yapın.', 401);
  if (session.expires > Date.now() + 60000) return session.access;
  const { response, data } = await post('/auth/v1/token?grant_type=refresh_token', { refresh_token: session.refresh })
    .catch(() => { throw failure('Oturum yenilenemedi. İnternetinizi kontrol edip tekrar deneyin.', 424); });
  if ([400, 401, 403].includes(response.status)) {
    localStorage.removeItem(sessionKey);
    throw failure('Oturum sona erdi. Yeniden giriş yapın.', 401);
  }
  if (!response.ok) throw failure('Oturum yenilenemedi. Biraz sonra tekrar deneyin.', 424);
  return saveSession(data).access;
}

async function requestAdmin(action, fields) {
  if (action === 'login') {
    const { response, data } = await post('/auth/v1/token?grant_type=password', fields);
    if (response.status === 429) throw failure('Çok fazla giriş denemesi. Bir süre sonra tekrar deneyin.', 429);
    if (!response.ok) throw failure('Giriş yapılamadı. E-posta ve şifrenizi kontrol edin.', response.status);
    saveSession(data);
    return data;
  }
  if (action === 'logout') {
    const session = readSession();
    localStorage.removeItem(sessionKey);
    if (session) await post('/auth/v1/logout?scope=local', {}, session.access).catch(() => {});
    return {};
  }
  if (action.startsWith('adisyon_')) {
    const { response, data } = await post(`/rest/v1/rpc/${action}`, fields, await currentToken());
    if (response.status === 401) {
      localStorage.removeItem(sessionKey);
      throw failure('Oturum sona erdi. Yeniden giriş yapın.', 401);
    }
    // Veritabanı kurulumu henüz yapılmadıysa panel eskisi gibi çalışır.
    if (response.status === 404 && action === 'adisyon_role') return null;
    if (!response.ok) throw failure(data?.code === 'P0001' ? data.message : 'Adisyon işlemi yapılamadı. Tekrar deneyin.', response.status);
    return data;
  }
  if (action === 'delete_member') {
    const { response, data } = await post('/rest/v1/rpc/admin_delete_member', { p_member_id: fields.member_id }, await currentToken());
    if (response.status === 401) localStorage.removeItem(sessionKey);
    if (response.ok && data === true) return {};
    if (response.status === 404) throw failure('Üye silme özelliği henüz açılmadı. Supabase kodunu çalıştırın.', 404);
    throw failure(data?.code === 'P0001' ? data.message : 'Üye silinemedi. Tekrar deneyin.', response.status);
  }
  if (action === 'get_announcement' || action === 'set_announcement') {
    const { response, data } = await post(`/rest/v1/rpc/${action}`, fields, await currentToken());
    if (response.status === 401) localStorage.removeItem(sessionKey);
    if (response.status === 404) throw failure('Duyuru özelliği henüz açılmadı. Supabase kodunu çalıştırın.', 404);
    if (!response.ok) throw failure(data?.code === 'P0001' ? data.message : 'Duyuru işlemi yapılamadı. Tekrar deneyin.', response.status);
    return { text: data || '' };
  }
  const { response, data } = await post('/functions/v1/soylu-admin', { action, ...fields }, await currentToken());
  if (response.status === 401 || response.status === 403) localStorage.removeItem(sessionKey);
  if (!response.ok || !data) throw failure(data?.error || 'Sunucuya şu anda ulaşılamıyor.', response.status);
  return data;
}

// Türkçe Excel noktalı virgülle ayrılmış dosyayı doğrudan açar.
function membersCsv(members) {
  const cell = value => {
    const text = String(value ?? '');
    // Üyenin yazdığı ad Excel'de formül olarak çalışmasın.
    return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
  };
  const rows = members.map(m => [m.username, m.full_name, m.points, m.created_at, m.id]);
  return '\ufeff' + [['Kullanıcı adı', 'Ad soyad', 'Puan', 'Üyelik tarihi', 'Üye no'], ...rows]
    .map(row => row.map(cell).join(';')).join('\r\n');
}

async function saveFile(file) {
  // iPhone ve iPad'de dosya, paylaşma ekranından "Dosyalar"a kaydedilir.
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] });
    return;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

function showSignin(message = '') {
  removeRail();
  workspace?.remove();
  workspace = undefined;
  signin.hidden = false;
  main.append(install);
  loginFields.disabled = false;
  loginForm.reset();
  showStatus(loginStatus, message);
}

// Personel paneli telefonun ana ekranına ekleyebilsin (giriş ve personel ekranında).
const install = (() => {
  const box = document.createElement('div');
  const button = document.createElement('button');
  const steps = document.createElement('p');
  box.className = 'install-box';
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = 'Ana ekrana ekle';
  steps.className = 'muted';
  steps.hidden = true;
  box.append(button, steps);
  box.hidden = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let prompt;
  let waiting;
  addEventListener('beforeinstallprompt', event => { event.preventDefault(); prompt = event; waiting?.(); });
  addEventListener('appinstalled', () => { box.hidden = true; });
  button.addEventListener('click', async () => {
    // Android izin penceresini bazen birkaç saniye geç hazırlar.
    if (!prompt) {
      button.disabled = true;
      button.textContent = 'Hazırlanıyor…';
      await new Promise(done => { waiting = done; setTimeout(done, 4000); });
      waiting = undefined;
      button.disabled = false;
      button.textContent = 'Ana ekrana ekle';
    }
    const ask = prompt;
    if (ask) {
      prompt = undefined;
      try {
        await ask.prompt();
        if ((await ask.userChoice).outcome === 'accepted') box.hidden = true;
      } catch {
        prompt = ask;
        button.textContent = 'Şimdi ekle';
      }
      return;
    }
    steps.textContent = /iPhone|iPad|iPod/.test(navigator.userAgent)
      ? 'Safari’de Paylaş düğmesine basın, sonra “Ana Ekrana Ekle”yi seçin.'
      : 'Tarayıcının ⋮ menüsünden “Ana ekrana ekle” ya da “Uygulamayı yükle”yi seçin.';
    steps.hidden = false;
  });
  return box;
})();
main.append(install);

const onAdisyonError = error => { if (error.status === 401) showSignin(error.message); };

// Personel, Supabase hesabı olmadan "personel" adı ve PIN ile girer; anahtarı bu cihazda saklanır.
const staffKey = 'soylu_staff_token';
const readStaff = () => localStorage.getItem(staffKey);

async function staffRpc(name, fields) {
  const { response, data } = await post(`/rest/v1/rpc/${name}`, fields);
  if (response.ok) return data;
  if (data?.code === 'P0001' && data.message.startsWith('Personel oturumu')) {
    localStorage.removeItem(staffKey);
    throw failure(data.message, 401);
  }
  throw failure(data?.code === 'P0001' ? data.message : 'Adisyon işlemi yapılamadı. Tekrar deneyin.', response.status);
}

const staffApi = (action, fields = {}) =>
  staffRpc(action.replace('adisyon_', 'adisyon_staff_'), { ...fields, p_token: readStaff() });

async function staffLogin(pin) {
  const result = await staffRpc('adisyon_staff_login', { p_pin: pin });
  if (result.durum === 'ok') {
    localStorage.removeItem(sessionKey);
    localStorage.setItem(staffKey, result.token);
    return;
  }
  throw failure(result.durum === 'locked' ? 'Çok fazla yanlış deneme. 5 dakika sonra tekrar deneyin.'
    : result.durum === 'unset' ? 'Personel PIN’i henüz belirlenmedi.' : 'PIN yanlış ya da daha önce kullanılmış. Yeni PIN’i yöneticiden isteyin.', 400);
}

// Personel yalnızca adisyonu görür.
function showStaff() {
  const view = document.createElement('div');
  const section = document.createElement('section');
  const logout = document.createElement('button');
  view.className = 'workspace';
  section.className = 'panel';
  logout.type = 'button';
  logout.className = 'secondary';
  logout.textContent = 'Çıkış';
  logout.addEventListener('click', async () => {
    if (readStaff()) {
      await staffRpc('adisyon_staff_logout', { p_token: readStaff() }).catch(() => {});
      localStorage.removeItem(staffKey);
    } else await api('logout');
    showSignin('Oturum kapatıldı.');
  });
  // Sayfayı yeniler; personel girişi açık kalır.
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'staff-reload';
  reload.textContent = 'Sayfayı yenile';
  reload.addEventListener('click', () => location.reload());
  view.append(reload, section, logout);
  signin.hidden = true;
  workspace = view;
  main.append(view, install);
  mountAdisyon(section, { api: readStaff() ? staffApi : api, role: 'staff', onError: onAdisyonError });
}

async function openPanel() {
  const role = await api('adisyon_role');
  if (role === 'staff') return showStaff();
  showWorkspace((await api('list_members')).members);
  install.remove();
  if (role !== 'owner') return;
  const section = document.createElement('section');
  section.className = 'panel adisyon-panel';
  // Adisyon ile puan/üye işlemleri aynı adreste iki ayrı bölümdür.
  const heading = workspace.querySelector('.workspace-heading');
  const loyalty = document.createElement('div');
  loyalty.className = 'workspace';
  while (heading.nextSibling) loyalty.append(heading.nextSibling);
  const tabs = document.createElement('nav');
  tabs.className = 'tabs sections';
  const view = workspace;
  const buttons = [['Adisyon', section], ['Puan ve Üyeler', loyalty]].map(([text, part]) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.textContent = text;
    tab.addEventListener('click', () => {
      show(part);
      // Adisyondan eklenen puanlar görünsün diye üye listesi yenilenir.
      if (part === loyalty) view.querySelector('.search-form').requestSubmit();
    });
    return { tab, part };
  });
  function show(part) {
    for (const b of buttons) {
      b.part.hidden = b.part !== part;
      b.tab.className = b.part === part ? '' : 'secondary';
      b.tab.setAttribute('aria-pressed', String(b.part === part));
    }
  }
  tabs.append(...buttons.map(b => b.tab));
  heading.after(tabs, section, loyalty);
  show(section);
  mountAdisyon(section, {
    api,
    role,
    loadMembers: async () => (await api('list_members')).members,
    addPoints: (member_id, amount, description) => api('adjust_points', { member_id, amount, description }),
    onError: onAdisyonError,
  });
  showRail(buttons[0].tab, buttons[1].tab);
}

// Yönetici ekranı temiz kalsın: bütün düğmeler soldaki dar menüde toplanır.
let rail;
let railToggle;

document.addEventListener('click', event => {
  if (!rail?.classList.contains('open') || rail.contains(event.target) || railToggle.contains(event.target)) return;
  rail.classList.remove('open');
  railToggle.setAttribute('aria-expanded', 'false');
});

function removeRail() {
  rail?.remove();
  railToggle?.remove();
  rail = railToggle = undefined;
  document.body.classList.remove('has-rail');
}

function showRail(tables, loyalty) {
  removeRail();
  const view = workspace;
  const icon = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  const pages = [];
  const item = (text, path, action, page = false) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.innerHTML = `${icon(path)}<span>${text}</span>`;
    node.addEventListener('click', () => {
      action();
      if (page) pages.forEach(x => x.setAttribute('aria-pressed', String(x === node)));
    });
    if (page) pages.push(node);
    return node;
  };
  const section = name => () => { tables.click(); view.querySelector(`button[name="${name}"]`).click(); };
  const link = document.createElement('a');
  link.href = '../';
  link.innerHTML = `${icon('M12 3l9 8h-3v9h-5v-6h-2v6H6v-9H3z')}<span>Müşteri</span>`;
  link.title = 'Sadakat uygulaması';
  rail = document.createElement('nav');
  rail.className = 'rail';
  rail.setAttribute('aria-label', 'Menü');
  rail.append(
    item('Masalar', 'M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3zM13 13h8v8h-8z', section('nav-tables'), true),
    item('Puan', 'M12 2l3 6.5 7 .8-5.2 4.8 1.4 7L12 17.6 5.800 21.100l1.400-7L2 9.300l7-.8z', () => loyalty.click(), true),
    item('Diğer', 'M3 5h18v3H3zM3 10.500h18v3H3zM3 16h18v3H3z', section('nav-more'), true),
    item('Yenile', 'M12 4a8 8 0 1 0 7.700 10h-3.200A5 5 0 1 1 12 7c1.400 0 2.600.6 3.500 1.500L13 11h8V3l-3.300 3.300A8 8 0 0 0 12 4z', () => view.querySelector('#admin-refresh').click()),
    item('Çıkış', 'M4 3h9v3H7v12h6v3H4zM15 7l6 5-6 5v-3.500H9v-3h6z', () => view.querySelector('#admin-logout').click()),
    link,
  );
  pages[0].setAttribute('aria-pressed', 'true');
  // Telefonda menü üç çizgi düğmesinin arkasında durur.
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'rail-toggle';
  toggle.textContent = '☰';
  toggle.setAttribute('aria-label', 'Menü');
  const open = value => {
    rail.classList.toggle('open', value);
    toggle.setAttribute('aria-expanded', String(value));
  };
  toggle.addEventListener('click', () => open(!rail.classList.contains('open')));
  rail.addEventListener('click', event => { if (event.target.closest('button, a')) open(false); });
  // Menünün dışına dokununca kapanır.
  rail.addEventListener('keydown', event => { if (event.key === 'Escape') open(false); });
  open(false);
  railToggle = toggle;
  document.body.classList.add('has-rail');
  document.body.append(toggle, rail);
}

function showWorkspace(initialMembers) {
  const view = workspaceTemplate.content.firstElementChild.cloneNode(true);
  const $ = selector => view.querySelector(selector);
  const searchForm = $('.search-form');
  const searchButton = searchForm.querySelector('button');
  const searchResults = $('#member-results');
  const searchStatus = $('#search-status');
  const memberView = $('.member-workspace');
  const memberList = $('.member-list');
  const backButton = $('#member-back');
  const pointsForm = $('.points-form');
  const pointsButton = pointsForm.querySelector('button');
  const pointsStatus = $('#points-status');
  const pointsBalance = $('#member-points');
  const history = $('#points-history');
  const historyStatus = $('#history-status');
  const historyMore = $('#history-more');
  const logoutButton = $('#admin-logout');
  const refreshButton = $('#admin-refresh');
  const uncertainBalances = new Set();
  const redeemList = $('#redeem-list');
  const rewardList = $('#reward-list');
  const rewardForm = $('.reward-form');
  const rewardStatus = $('#reward-status');
  const resetPinButton = $('#reset-pin');
  const pinStatus = $('#pin-status');
  const deleteButton = $('#delete-member');
  const deleteStatus = $('#delete-status');
  const deleteConfirm = $('#delete-confirm');
  const deletedStatus = $('#deleted-status');
  const operation = pointsForm.elements.operation;
  const amountInput = pointsForm.elements.amount;

  let selection;
  let query = '';
  let adjusting = false;
  let searching = false;
  let rewards = [];

  // Üye kartı açıkken liste gizlenir.
  function showMember(open) {
    memberView.hidden = backButton.hidden = !open;
    memberList.hidden = open || !searchResults.children.length;
  }

  function closeMember() {
    selection = undefined;
    showMember(false);
  }

  function syncButtons() {
    backButton.disabled = adjusting;
    searchButton.disabled = adjusting || searching;
    pointsButton.disabled = adjusting || searching || !selection?.balanceVerified;
    logoutButton.disabled = adjusting;
    refreshButton.disabled = adjusting;
    deleteButton.disabled = adjusting || searching;
    for (const button of searchResults.querySelectorAll('button')) button.disabled = adjusting || searching;
    for (const button of redeemList.querySelectorAll('button')) {
      button.disabled = adjusting || searching || !selection?.balanceVerified || selection.member.points < Number(button.dataset.cost);
    }
  }

  function fail(element, error) {
    if (error.status === 401) showSignin(error.message);
    else showStatus(element, error.message);
  }

  function updatePointsForm() {
    const purchase = operation.value === 'purchase';
    $('#points-amount-label').textContent = purchase ? 'Alışveriş tutarı (TL)' : 'Puan miktarı';
    amountInput.min = purchase ? TL_PER_POINT : 1;
    amountInput.max = purchase ? 100000 * TL_PER_POINT : 100000;
    amountInput.step = purchase ? 'any' : 1;
    const points = Math.floor(Number(amountInput.value) / TL_PER_POINT);
    $('#points-preview').textContent = purchase && points > 0 ? `${numberFormat.format(points)} puan eklenecek` : '';
  }

  function rewardRow(reward, label, action) {
    const item = document.createElement('li');
    const text = document.createElement('span');
    const cost = document.createElement('small');
    const button = document.createElement('button');
    item.className = 'reward-row';
    text.textContent = reward.name;
    cost.textContent = `${numberFormat.format(reward.points_cost)} puan`;
    text.append(cost);
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    button.dataset.cost = reward.points_cost;
    button.addEventListener('click', () => void action(reward, button));
    item.append(text, button);
    return item;
  }

  function emptyRow(message) {
    const item = document.createElement('li');
    item.className = 'muted';
    item.textContent = message;
    return item;
  }

  async function loadRewards() {
    try {
      ({ rewards } = await api('list_rewards'));
      if (!view.isConnected) return;
      const none = 'Henüz ödül eklenmedi.';
      rewardList.replaceChildren(...(rewards.length ? rewards.map(r => rewardRow(r, 'Kaldır', removeReward)) : [emptyRow(none)]));
      redeemList.replaceChildren(...(rewards.length ? rewards.map(r => rewardRow(r, 'Kullandır', redeem)) : [emptyRow(none)]));
      syncButtons();
    } catch (error) {
      if (view.isConnected) fail(rewardStatus, error);
    }
  }

  async function removeReward(reward, button) {
    if (!confirm(`"${reward.name}" ödülü kaldırılsın mı?`)) return;
    button.disabled = true;
    try {
      await api('delete_reward', { reward_id: reward.id });
      showStatus(rewardStatus, 'Ödül kaldırıldı.');
      await loadRewards();
    } catch (error) {
      button.disabled = false;
      if (view.isConnected) fail(rewardStatus, error);
    }
  }

  async function redeem(reward) {
    if (!selection) return;
    const name = selection.member.full_name || selection.member.username;
    if (!confirm(`${name} için "${reward.name}" kullanılsın mı? ${reward.points_cost} puan düşecek.`)) return;
    await changePoints('redeem_reward', { reward_id: reward.id }, `Ödül kullanıldı: ${reward.name}`);
  }

  function renderMembers(members) {
    const normalize = value => (value || '').toLocaleLowerCase('tr-TR').replaceAll('ı', 'i');
    const term = normalize(query);
    const matches = members.filter(member =>
      normalize(member.username).includes(term) || normalize(member.full_name).includes(term)
    );
    searchResults.replaceChildren();
    for (const member of matches) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      const name = document.createElement('span');
      const username = document.createElement('small');
      button.type = 'button';
      button.className = 'secondary';
      name.textContent = member.full_name || member.username;
      username.textContent = `Kullanıcı adı: ${member.username}`;
      button.append(name, username);
      button.addEventListener('click', () => void selectMember(member));
      item.append(button);
      searchResults.append(item);
    }
    searchResults.hidden = !matches.length;
    memberList.hidden = !matches.length;
    showStatus(searchStatus, matches.length ? `${matches.length} üye` : 'Görüntülenebilecek eşleşme bulunamadı.');
    syncButtons();
    return matches;
  }

  function historyItem(entry) {
    const item = document.createElement('li');
    const heading = document.createElement('div');
    const amount = document.createElement('strong');
    heading.className = 'history-entry-heading';
    const type = entry.amount > 0 ? 'Puan ekleme' : entry.amount < 0 ? 'Puan çıkarma' : 'Puan işlemi';
    amount.textContent = `${type} (${entry.amount > 0 ? '+' : ''}${numberFormat.format(entry.amount)} puan)`;
    heading.append(amount);
    if (entry.created_at) {
      const date = new Date(entry.created_at);
      if (Number.isFinite(date.getTime())) {
        const time = document.createElement('time');
        time.dateTime = date.toISOString();
        time.textContent = dateFormat.format(date);
        heading.append(time);
      }
    }
    item.append(heading);
    if (entry.description) {
      const note = document.createElement('p');
      note.textContent = entry.description;
      item.append(note);
    }
    return item;
  }

  async function loadHistory(selected, offset = 0) {
    const attempt = Symbol();
    selected.historyAttempt = attempt;
    const current = () => view.isConnected && selection === selected && selected.historyAttempt === attempt;
    if (!offset) {
      history.replaceChildren();
      history.hidden = true;
    }
    historyMore.hidden = true;
    historyMore.disabled = true;
    showStatus(historyStatus, 'Puan geçmişi yükleniyor…');

    try {
      const result = await api('history', { member_id: selected.id, offset });
      if (!current()) return;
      history.append(...result.entries.map(historyItem));
      history.hidden = !history.children.length;
      showStatus(historyStatus, history.hidden ? 'Görüntülenebilecek puan hareketi yok.' : '');
      selected.nextOffset = result.nextOffset;
      historyMore.hidden = result.nextOffset === null;
    } catch (error) {
      if (current()) {
        fail(historyStatus, error);
        if (offset) historyMore.hidden = false;
      }
    } finally {
      if (current()) historyMore.disabled = false;
    }
  }

  async function selectMember(member) {
    if (adjusting || searching) return;
    const selected = { id: member.id, member, nextOffset: null, balanceVerified: !uncertainBalances.has(member.id) };
    selection = selected;
    const memberHeading = $('#member-heading');
    memberHeading.textContent = member.full_name || member.username;
    $('#member-username').textContent = `Kullanıcı adı: ${member.username}`;
    pointsBalance.textContent = selected.balanceVerified ? numberFormat.format(member.points) : '—';
    pointsForm.reset();
    updatePointsForm();
    showStatus(pinStatus);
    showStatus(deleteStatus);
    showStatus(deletedStatus);
    askDelete(false);
    showStatus(pointsStatus, selected.balanceVerified ? '' : 'Güncel bakiyeyi görmek için üye listesini yenileyin.');
    showMember(true);
    syncButtons();
    memberHeading.focus({ preventScroll: true });
    backButton.scrollIntoView({ block: 'start' });
    await loadHistory(selected);
  }

  backButton.addEventListener('click', () => {
    if (adjusting) return;
    closeMember();
    memberList.scrollIntoView({ block: 'start' });
  });

  historyMore.addEventListener('click', () => {
    if (selection?.nextOffset != null && !adjusting) void loadHistory(selection, selection.nextOffset);
  });

  searchForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (searching || adjusting) return;
    searching = true;
    syncButtons();
    showStatus(searchStatus, 'Üyeler aranıyor…');
    let only;

    try {
      const nextQuery = searchForm.elements.query.value.trim();
      const { members } = await api('list_members');
      if (!view.isConnected) return;
      query = nextQuery;
      selection = undefined;
      closeMember();
      uncertainBalances.clear();
      const matches = renderMembers(members);
      if (query && matches.length === 1) [only] = matches;
    } catch (error) {
      if (view.isConnected) fail(searchStatus, error);
    } finally {
      searching = false;
      syncButtons();
    }
    // Aramada tek üye çıkarsa kartı hemen açılır.
    if (only && view.isConnected) void selectMember(only);
  });

  async function changePoints(action, fields, done) {
    if (adjusting || searching || !selection?.balanceVerified || memberView.hidden) return;
    const selected = selection;
    adjusting = true;
    syncButtons();
    showStatus(pointsStatus, 'Puan işlemi kaydediliyor…');
    try {
      const { balance } = await api(action, { member_id: selected.id, ...fields });
      if (!view.isConnected) return;
      if (!Number.isSafeInteger(balance) || balance < 0) throw new Error('İşlem sonucu doğrulanamadı.');
      selected.member.points = balance;
      pointsBalance.textContent = numberFormat.format(balance);
      pointsForm.reset();
      updatePointsForm();
      showStatus(pointsStatus, done);
      await loadHistory(selected);
    } catch (error) {
      if (!view.isConnected) return;
      if ([400, 401, 403, 409, 424].includes(error.status)) {
        fail(pointsStatus, error);
      } else {
        // İşlem kaydedilmiş olabilir: bakiye yenilenmeden ikinci kez puan verilmesin.
        selected.balanceVerified = false;
        uncertainBalances.add(selected.id);
        pointsBalance.textContent = '—';
        showStatus(pointsStatus, 'İşlem sonucu doğrulanamadı. Tekrar denemeden önce "Ara / yenile" düğmesine basın.');
      }
    } finally {
      adjusting = false;
      syncButtons();
    }
  }

  pointsForm.addEventListener('submit', event => {
    event.preventDefault();
    const value = Number(amountInput.value);
    const note = pointsForm.elements.note.value.trim();
    const purchase = operation.value === 'purchase';
    const points = purchase ? Math.floor(value / TL_PER_POINT) : value;
    const label = purchase ? `${numberFormat.format(value)} TL alışveriş` : '';
    void changePoints('adjust_points', {
      amount: operation.value === 'subtract' ? -points : points,
      description: [label, note].filter(Boolean).join(' – ') || (operation.value === 'subtract' ? 'Puan düşüldü' : 'Puan eklendi'),
    }, operation.value === 'subtract' ? `${points} puan düşüldü.` : `${points} puan eklendi.`);
  });
  resetPinButton.addEventListener('click', async () => {
    if (!selection) return;
    const selected = selection;
    const name = selected.member.full_name || selected.member.username;
    if (!confirm(`${name} için yeni PIN verilsin mi? Eski PIN artık çalışmayacak.`)) return;
    resetPinButton.disabled = true;
    showStatus(pinStatus, 'Yeni PIN hazırlanıyor…');
    try {
      const { pin } = await api('reset_pin', { member_id: selected.id });
      if (selection === selected) showStatus(pinStatus, `Yeni PIN: ${pin} (kullanıcı adı: ${selected.member.username}). Müşteriye şimdi söyleyin, bir daha gösterilmez.`);
    } catch (error) {
      if (view.isConnected && selection === selected) fail(pinStatus, error);
    } finally {
      resetPinButton.disabled = false;
    }
  });
  // Onay sayfanın içinde sorulur; tarayıcı pencereleri engellese de çalışır.
  function askDelete(open) {
    deleteConfirm.hidden = !open;
    deleteButton.hidden = open;
  }
  deleteButton.addEventListener('click', () => {
    if (!selection) return;
    const { member } = selection;
    $('#delete-question').textContent = `${member.full_name || member.username} (kullanıcı adı: ${member.username}) kalıcı olarak silinsin mi? Puanı ve geçmişi de silinir, geri alınamaz.`;
    showStatus(deleteStatus);
    askDelete(true);
    $('#delete-no').focus();
  });
  $('#delete-no').addEventListener('click', () => askDelete(false));
  $('#delete-yes').addEventListener('click', async () => {
    if (!selection || adjusting || searching) return;
    askDelete(false);
    const { id, member } = selection;
    const name = member.full_name || member.username;
    adjusting = true;
    syncButtons();
    showStatus(deleteStatus, 'Siliniyor…');
    let deleted = false;
    try {
      await api('delete_member', { member_id: id });
      deleted = true;
    } catch (error) {
      if (view.isConnected) fail(deleteStatus, error);
    } finally {
      adjusting = false;
      syncButtons();
    }
    if (!deleted || !view.isConnected) return;
    selection = undefined;
    closeMember();
    searchForm.reset();
    searchForm.requestSubmit();
    showStatus(deletedStatus, `${name} silindi.`);
    deletedStatus.scrollIntoView({ block: 'center' });
  });
  const backupButton = $('#backup');
  const backupStatus = $('#backup-status');
  const lastBackup = localStorage.getItem('soylu_last_backup');
  showStatus(backupStatus, lastBackup ? `Bu cihazda son yedek: ${lastBackup}` : 'Bu cihazda henüz yedek alınmadı.');
  backupButton.addEventListener('click', async () => {
    backupButton.disabled = true;
    showStatus(backupStatus, 'Yedek hazırlanıyor…');
    try {
      const { members } = await api('list_members');
      const now = new Date();
      const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
      await saveFile(new File([membersCsv(members)], `soylu-kafe-yedek-${day}.csv`, { type: 'text/csv' }));
      localStorage.setItem('soylu_last_backup', dateFormat.format(now));
      // Supabase tek seferde en çok 1000 satır verir.
      showStatus(backupStatus, members.length >= 1000
        ? 'Dikkat: yalnızca ilk 1000 üye yedeklendi. Sistemin güncellenmesi gerekiyor.'
        : `${members.length} üyenin yedeği hazırlandı.`);
    } catch (error) {
      if (!view.isConnected) return;
      if (error.name === 'AbortError') showStatus(backupStatus, 'Yedek kaydedilmedi.');
      else fail(backupStatus, error);
    } finally {
      backupButton.disabled = false;
    }
  });
  const announcementForm = $('.announcement-form');
  const announcementStatus = $('#announcement-status');
  const announcementButtons = announcementForm.querySelectorAll('button');

  async function announcement(action, fields, done) {
    for (const button of announcementButtons) button.disabled = true;
    try {
      const { text } = await api(action, fields);
      if (!view.isConnected) return;
      announcementForm.elements.text.value = text;
      showStatus(announcementStatus, done);
    } catch (error) {
      if (view.isConnected) fail(announcementStatus, error);
    } finally {
      for (const button of announcementButtons) button.disabled = false;
    }
  }

  announcementForm.addEventListener('submit', event => {
    event.preventDefault();
    void announcement('set_announcement', { p_text: announcementForm.elements.text.value }, 'Duyuru yayınlandı.');
  });
  $('#announcement-remove').addEventListener('click', () => void announcement('set_announcement', { p_text: '' }, 'Duyuru kaldırıldı.'));

  operation.addEventListener('change', () => { amountInput.value = ''; updatePointsForm(); });
  amountInput.addEventListener('input', updatePointsForm);

  rewardForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = rewardForm.querySelector('button');
    button.disabled = true;
    try {
      await api('add_reward', { name: rewardForm.elements.name.value, points_cost: Number(rewardForm.elements.cost.value) });
      rewardForm.reset();
      showStatus(rewardStatus, 'Ödül eklendi.');
      await loadRewards();
    } catch (error) {
      if (view.isConnected) fail(rewardStatus, error);
    } finally {
      button.disabled = false;
    }
  });

  // Ana ekrana eklenen uygulamada tarayıcının yenileme düğmesi yoktur.
  refreshButton.addEventListener('click', () => location.reload());

  logoutButton.addEventListener('click', async () => {
    if (adjusting) return;
    logoutButton.disabled = true;
    try {
      await api('logout');
      if (view.isConnected) showSignin('Oturum kapatıldı.');
    } catch (error) {
      if (view.isConnected) showStatus(searchStatus, error.message);
      logoutButton.disabled = false;
    }
  });

  signin.hidden = true;
  workspace = view;
  main.append(view);
  renderMembers(initialMembers);
  updatePointsForm();
  void loadRewards();
  void announcement('get_announcement', {}, '');
  $('#member-query').focus();
}

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (loginFields.disabled) return;
  const values = new FormData(loginForm);
  loginFields.disabled = true;
  showStatus(loginStatus, 'Yönetici girişi doğrulanıyor…');
  try {
    const typed = values.get('email').trim();
    if (typed.toLocaleLowerCase('tr-TR') === 'personel') {
      await staffLogin(values.get('password'));
      showStaff();
    } else {
      await api('login', { email: typed, password: values.get('password') });
      localStorage.removeItem(staffKey);
      await openPanel();
    }
    loginForm.reset();
  } catch (error) {
    loginForm.elements.password.value = '';
    showStatus(loginStatus, error.message);
  } finally {
    loginFields.disabled = false;
  }
});

if (readStaff()) {
  showStaff();
} else if (!readSession()) {
  showSignin();
} else {
  try {
    await openPanel();
  } catch (error) {
    showSignin(error.message);
  }
}
