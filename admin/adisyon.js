const money = value => `${new Intl.NumberFormat('tr-TR').format(value)} ₺`;
const TABLES = [
  ...Array.from({ length: 9 }, (_, i) => ({ code: `ic-${i + 1}`, name: `İç ${i + 1}` })),
  ...Array.from({ length: 7 }, (_, i) => ({ code: `dis-${i + 1}`, name: `Dış ${i + 1}` })),
];
const total = order => (order?.items || []).reduce((sum, i) => sum + Math.round(i.price * 100) * i.qty, 0) / 100;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// loadMembers ve addPoints yalnızca yönetici (sahip) girişinde verilir.
export function mountAdisyon(root, { api, role, loadMembers, addPoints, onError }) {
  let state = { menu: [], orders: [] };
  let table;
  let members = [];
  let busy = false;
  let closing = false;

  const status = el('p', { className: 'notice', hidden: true });
  status.setAttribute('role', 'status');
  const grid = el('div');
  const detail = el('div', { hidden: true });
  root.replaceChildren(el('h2', { textContent: 'Adisyon' }), status, grid, detail);

  const say = (message = '') => { status.hidden = !message; status.textContent = message; };
  const orderFor = code => state.orders.find(o => o.table === code);
  const button = (textContent, onclick, className = 'secondary') =>
    el('button', { type: 'button', textContent, onclick, className, disabled: busy });

  async function refresh() {
    try {
      state = await api('adisyon_state');
      if (root.isConnected) render();
    } catch (error) {
      if (!root.isConnected) return;
      say(error.message);
      onError(error);
    }
  }

  async function act(work) {
    if (busy) return;
    busy = true;
    say();
    render();
    try {
      await work();
    } catch (error) {
      say(error.message);
      onError(error);
    }
    busy = false;
    if (root.isConnected) await refresh();
  }

  function renderTables() {
    const tableButton = t => {
      const sum = total(orderFor(t.code));
      const node = button('', () => { table = t; closing = false; say(); render(); }, sum ? '' : 'secondary');
      node.append(el('span', { textContent: t.name }), el('small', { textContent: sum ? money(sum) : 'Boş' }));
      return node;
    };
    grid.replaceChildren(...[['İç', 'ic-'], ['Dış', 'dis-']].flatMap(([title, prefix]) => [
      el('h3', { textContent: title }),
      el('div', { className: 'tables' }, ...TABLES.filter(t => t.code.startsWith(prefix)).map(tableButton)),
    ]));
  }

  function renderDetail() {
    const order = orderFor(table.code);
    const sum = total(order);
    const lines = (order?.items || []).map(item => {
      const change = delta => act(() => api('adisyon_change', {
        p_table: table.code, p_menu: item.menu_id, p_delta: delta, p_price: item.price,
      }));
      const plus = button('+', () => change(1));
      // Menüden kalkan veya fiyatı değişen satıra ekleme yapılmaz.
      plus.disabled = busy || !state.menu.some(m => m.id === item.menu_id && Number(m.price) === Number(item.price));
      return el('li', { className: 'reward-row' },
        el('span', { textContent: `${item.qty} × ${item.name}` }, el('small', { textContent: money(item.price * item.qty) })),
        el('span', { className: 'qty' }, button('−', () => change(-1)), plus));
    });

    // Sekmeyle kategori seçilir; ürünler büyük düğmelerde, dokunuldukça eklenir.
    const names = [...new Set(state.menu.map(m => m.category))];
    if (!names.includes(category)) category = names.includes('Sıcak İçecekler') ? 'Sıcak İçecekler' : names[0];
    const tabs = el('div', { className: 'tabs' }, ...names.map(name =>
      button(name, () => { category = name; render(); }, name === category ? '' : 'secondary')));
    const products = el('div', { className: 'products' }, ...state.menu.filter(m => m.category === category).map(m => {
      const count = (order?.items || []).filter(i => i.menu_id === m.id).reduce((n, i) => n + i.qty, 0);
      const node = button('', () => act(() => api('adisyon_change', { p_table: table.code, p_menu: m.id, p_delta: 1 })),
        count ? 'secondary chosen' : 'secondary');
      node.append(el('span', { textContent: m.name }), el('small', { textContent: money(m.price) }));
      if (count) node.append(el('b', { textContent: count }));
      return node;
    }));

    const head = el('div', { className: 'order-head' },
      button('←', () => { table = undefined; say(); render(); }),
      el('h3', { textContent: `${table.name} · ${money(sum)}` }));
    if (sum && !closing) head.append(button('Hesap al', () => { closing = true; render(); }, ''));
    const list = el('ul', { className: 'history' },
      ...(lines.length ? lines : [el('li', { className: 'muted', textContent: 'Henüz ürün yok.' })]));
    detail.replaceChildren(head, ...(closing && sum ? [closeBox(order)] : [tabs, products, list]));
  }

  function closeBox(order) {
    const box = el('div', { className: 'close-box' });
    const name = el('input', { maxLength: 80, autocomplete: 'off', placeholder: 'Boş bırakılabilir' });
    const label = el('label', {}, addPoints ? 'İsim veya kullanıcı adı' : 'İsim', name);
    box.append(label);
    if (addPoints) {
      const list = el('datalist', { id: 'adisyon-members' },
        ...members.map(m => el('option', { value: m.username, label: m.full_name || m.username })));
      name.setAttribute('list', list.id);
      box.append(list);
    }
    const picks = order.items.map(item => ({ item, qty: item.qty }));
    const summary = el('p');
    const confirm = button('', () => {}, '');
    const member = () => {
      const typed = name.value.trim().toLocaleLowerCase('tr-TR');
      return typed ? members.find(m => m.username.toLocaleLowerCase('tr-TR') === typed) : undefined;
    };
    const selected = () => total({ items: picks.map(p => ({ price: p.item.price, qty: p.qty })) });
    const update = () => {
      const sum = selected();
      const points = Math.floor(sum / 10);
      const found = member();
      summary.textContent = !addPoints ? '' : found
        ? `${found.full_name || found.username} üyesine ${points} puan eklenecek.`
        : name.value.trim() ? 'Bu kullanıcı adıyla üye yok, puan eklenmeyecek.' : '';
      confirm.textContent = `${money(sum)} alındı`;
      confirm.disabled = busy || !sum;
    };
    for (const pick of picks) {
      const count = el('span');
      const step = delta => {
        pick.qty = Math.min(pick.item.qty, Math.max(0, pick.qty + delta));
        count.textContent = `${pick.qty} / ${pick.item.qty} × ${pick.item.name}`;
        update();
      };
      box.append(el('div', { className: 'reward-row pick' }, count,
        el('span', { className: 'qty' }, button('−', () => step(-1)), button('+', () => step(1)))));
      step(0);
    }
    name.oninput = update;
    confirm.onclick = () => {
      const found = member();
      const sum = selected();
      const points = Math.floor(sum / 10);
      const payer = name.value.trim();
      const items = picks.filter(p => p.qty).map(p => ({ menu_id: p.item.menu_id, price: p.item.price, qty: p.qty }));
      const tableName = table.name;
      void act(async () => {
        await api('adisyon_pay', { p_order: order.id, p_items: items, p_payer: found?.username || payer });
        closing = false;
        const done = `${tableName}: ${money(sum)} alındı.`;
        if (!found || !addPoints || !points) return say(done);
        const who = found.full_name || found.username;
        try {
          await addPoints(found.id, points, `${money(sum)} alışveriş – ${tableName}`);
          say(`${done} ${who}: +${points} puan.`);
        } catch {
          say(`${done} Puan doğrulanamadı. ${who} üyesinin puan geçmişine bakın; yoksa ${points} puanı elle ekleyin.`);
        }
      });
    };
    update();
    box.append(summary, confirm, button('Vazgeç', () => { closing = false; render(); }));
    return box;
  }

  let category;
  function render() {
    grid.hidden = Boolean(table);
    detail.hidden = !table;
    if (table) renderDetail();
    else renderTables();
  }

  if (role === 'owner') {
    const form = el('form', { className: 'announcement-form' });
    form.innerHTML = `
      <div class="field"><label>Ürün adı<input name="name" required maxlength="80"></label></div>
      <div class="field"><label>Kategori<input name="category" required maxlength="40"></label></div>
      <div class="field"><label>Fiyat (TL)<input name="price" type="number" min="0" step="0.01" required></label></div>
      <label class="check"><input name="hidden" type="checkbox"> Menüden kaldır</label>
      <button type="submit">Ürünü kaydet</button>`;
    // Var olan ürünün adı yazılınca bilgileri dolar.
    form.elements.name.onchange = () => {
      const found = state.menu.find(m => m.name === form.elements.name.value.trim());
      if (!found) return;
      form.elements.category.value = found.category;
      form.elements.price.value = found.price;
    };
    form.onsubmit = event => {
      event.preventDefault();
      const f = form.elements;
      void act(async () => {
        await api('adisyon_save_product', {
          p_name: f.name.value, p_category: f.category.value, p_price: Number(f.price.value), p_active: !f.hidden.checked,
        });
        say('Ürün kaydedildi.');
        form.reset();
      });
    };
    root.append(el('details', {}, el('summary', { textContent: 'Menü ve fiyat düzenle' }), form));
  }

  render();
  void refresh().then(async () => {
    if (loadMembers) members = await loadMembers().catch(() => []);
  });
  // Diğer cihazdaki siparişler görünsün. Hesap kapatılırken ekran yenilenmez.
  const timer = setInterval(() => {
    if (!root.isConnected) return clearInterval(timer);
    if (!busy && !closing && !document.hidden) void refresh();
  }, 7000);
}
