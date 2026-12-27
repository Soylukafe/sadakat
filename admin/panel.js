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
  const { response, data } = await post('/functions/v1/soylu-admin', { action, ...fields }, await currentToken());
  if (response.status === 401 || response.status === 403) localStorage.removeItem(sessionKey);
  if (!response.ok || !data) throw failure(data?.error || 'Sunucuya şu anda ulaşılamıyor.', response.status);
  return data;
}

function showSignin(message = '') {
  workspace?.remove();
  workspace = undefined;
  signin.hidden = false;
  loginFields.disabled = false;
  loginForm.reset();
  showStatus(loginStatus, message);
}

function showWorkspace(initialMembers) {
  const view = workspaceTemplate.content.firstElementChild.cloneNode(true);
  const $ = selector => view.querySelector(selector);
  const searchForm = $('.search-form');
  const searchButton = searchForm.querySelector('button');
  const searchResults = $('#member-results');
  const searchStatus = $('#search-status');
  const memberView = $('.member-workspace');
  const pointsForm = $('.points-form');
  const pointsButton = pointsForm.querySelector('button');
  const pointsStatus = $('#points-status');
  const pointsBalance = $('#member-points');
  const history = $('#points-history');
  const historyStatus = $('#history-status');
  const historyMore = $('#history-more');
  const logoutButton = $('#admin-logout');
  const uncertainBalances = new Set();
  const redeemList = $('#redeem-list');
  const rewardList = $('#reward-list');
  const rewardForm = $('.reward-form');
  const rewardStatus = $('#reward-status');
  const resetPinButton = $('#reset-pin');
  const pinStatus = $('#pin-status');
  const operation = pointsForm.elements.operation;
  const amountInput = pointsForm.elements.amount;

  let selection;
  let query = '';
  let adjusting = false;
  let searching = false;
  let rewards = [];

  function syncButtons() {
    searchButton.disabled = adjusting || searching;
    pointsButton.disabled = adjusting || searching || !selection?.balanceVerified;
    logoutButton.disabled = adjusting;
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
      username.textContent = `@${member.username}`;
      button.append(name, username);
      button.addEventListener('click', () => void selectMember(member));
      item.append(button);
      searchResults.append(item);
    }
    searchResults.hidden = !matches.length;
    showStatus(searchStatus, matches.length ? `${matches.length} üye` : 'Görüntülenebilecek eşleşme bulunamadı.');
    syncButtons();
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
    $('#member-username').textContent = `@${member.username}`;
    pointsBalance.textContent = selected.balanceVerified ? numberFormat.format(member.points) : '—';
    pointsForm.reset();
    updatePointsForm();
    showStatus(pinStatus);
    showStatus(pointsStatus, selected.balanceVerified ? '' : 'Güncel bakiyeyi görmek için üye listesini yenileyin.');
    memberView.hidden = false;
    syncButtons();
    memberHeading.focus();
    await loadHistory(selected);
  }

  historyMore.addEventListener('click', () => {
    if (selection?.nextOffset != null && !adjusting) void loadHistory(selection, selection.nextOffset);
  });

  searchForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (searching || adjusting) return;
    searching = true;
    syncButtons();
    showStatus(searchStatus, 'Üyeler aranıyor…');

    try {
      const nextQuery = searchForm.elements.query.value.trim();
      const { members } = await api('list_members');
      if (!view.isConnected) return;
      query = nextQuery;
      selection = undefined;
      memberView.hidden = true;
      uncertainBalances.clear();
      renderMembers(members);
    } catch (error) {
      if (view.isConnected) fail(searchStatus, error);
    } finally {
      searching = false;
      syncButtons();
    }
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
  $('#member-query').focus();
}

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (loginFields.disabled) return;
  const values = new FormData(loginForm);
  loginFields.disabled = true;
  showStatus(loginStatus, 'Yönetici girişi doğrulanıyor…');
  try {
    await api('login', { email: values.get('email').trim(), password: values.get('password') });
    const { members } = await api('list_members');
    loginForm.reset();
    showWorkspace(members);
  } catch (error) {
    loginForm.elements.password.value = '';
    showStatus(loginStatus, error.message);
  } finally {
    loginFields.disabled = false;
  }
});

if (!readSession()) {
  showSignin();
} else {
  try {
    showWorkspace((await api('list_members')).members);
  } catch (error) {
    showSignin(error.message);
  }
}
