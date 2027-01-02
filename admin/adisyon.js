const money = value => `${new Intl.NumberFormat('tr-TR').format(value)} ₺`;
const TABLES = [
  ...Array.from({ length: 9 }, (_, i) => ({ code: `ic-${i + 1}`, name: `İç ${i + 1}` })),
  ...Array.from({ length: 7 }, (_, i) => ({ code: `dis-${i + 1}`, name: `Dış ${i + 1}` })),
  // Paket satış masa gibi çalışır: ürün eklenir, hesap alınır.
  { code: 'paket', name: 'Paket' },
];
// Ürün adına göre tür; ilk eşleşen kazanır, hiçbiri değilse "Tabak Yemekler".
const GROUPS = [
  ['Ekmek Arası', /ekmek|döner|patso|tantuni|dürüm|tost|sandviç|burger/],
  ['Tabak Yemekler', null],
  ['Atıştırmalık ve Çorba', /çorba|patates|cips|salata/],
];
const groupOf = name => {
  const text = name.toLocaleLowerCase('tr-TR');
  return (GROUPS.find(([, match]) => match?.test(text)) ?? GROUPS[1])[0];
};

// Arama için: büyük/küçük harf ve Türkçe karakter farkı önemsiz.
const fold = text => (text || '').trim().toLocaleLowerCase('tr-TR')
  .replace(/ı/g, 'i').normalize('NFD').replace(/\p{M}/gu, '');

// İki kelime arasındaki harf farkı sayısı (yazım hatası için).
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}

// Yazılan isme en yakın en fazla 6 üye: baştan eşleşen, içinde geçen, sonra benzeyen.
function suggest(members, text) {
  const typed = fold(text);
  if (!typed) return [];
  const score = m => {
    const values = [fold(m.full_name), fold(m.username)].filter(Boolean);
    const words = values.flatMap(v => v.split(/\s+/));
    if (values.some(v => v.startsWith(typed))) return 0;
    if (words.some(w => w.startsWith(typed))) return 1;
    if (values.some(v => v.includes(typed))) return 2;
    const slack = typed.length >= 6 ? 2 : typed.length >= 3 ? 1 : 0;
    return slack && words.some(w => distance(typed, w.slice(0, typed.length)) <= slack) ? 3 : 9;
  };
  return members.map(m => [score(m), m]).filter(([s]) => s < 9)
    .sort((a, b) => a[0] - b[0] || (a[1].full_name || a[1].username).localeCompare(b[1].full_name || b[1].username, 'tr'))
    .slice(0, 6).map(([, m]) => m);
}

const METHODS = { nakit: 'Nakit', kredi: 'Kredi kartı', banka: 'Banka transferi' };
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
  let asking;
  // Son ödeme: puan yalnızca "Puan ekle"ye basılırsa sorulur.
  let lastPaid;
  let busy = false;
  let closing = false;
  let armed; // ilk dokunuşta onay bekleyen masa
  let armedAt = 0;
  let pending = 0; // sunucuya henüz işlenmemiş dokunuşlar
  let version = 0;
  let queue = Promise.resolve();
  let refreshError; // yenileme hatası, bağlantı gelince silinir

  const status = el('p', { className: 'notice', hidden: true });
  status.setAttribute('role', 'status');
  const grid = el('div');
  const detail = el('div', { hidden: true });
  // Kapatılan hesaplar ve tutarları yalnızca yöneticiye gösterilir (sunucu da denetler).
  const history = el('div', { hidden: true });
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
  const day = el('input', { type: 'date', value: today() });
  const records = el('div');
  history.append(el('label', {}, 'Gün', day), records);
  const views = el('div', { className: 'tabs views' });
  // Ana ekranda yalnızca masalar ve paket; diğer her şey "Diğer" sekmesinde.
  let showingMore = false;
  const more = el('div', { className: 'tabs views', hidden: true });
  const tools = el('div', { hidden: true });
  let showingHistory = false;
  // Veresiye defteri: ödenmemiş hesaplar, yalnızca yöneticiye.
  let showingBook = false;
  let moving;
  let removing;
  const book = el('div', { hidden: true });
  let debtorNames = [];
  const dayTotal = role === 'owner' ? totalButton() : undefined;
  root.replaceChildren(el('h2', { textContent: 'Adisyon' }), ...(role === 'owner' ? [views, more, dayTotal.panel] : []), status, grid, detail, history, book, tools);

  async function loadHistory() {
    const asked = day.value;
    records.replaceChildren(el('p', { className: 'muted', textContent: 'Yükleniyor…' }));
    try {
      const rows = await api('adisyon_history', { p_day: asked });
      if (asked !== day.value) return;
      records.replaceChildren(
        el('ul', { className: 'history' }, ...(rows.length ? rows.map(x => el('li', { className: 'reward-row' },
          el('span', { className: 'line-name', textContent: TABLES.find(t => t.code === x.table)?.name || x.table },
            el('small', { textContent: [new Date(x.closed_at).toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit' }), x.tahsilat ? 'Veresiye tahsilatı' : '', METHODS[x.method], x.payer,
              Number(x.veresiye) ? `Veresiye ${money(Number(x.veresiye))}` : ''].filter(Boolean).join(' · ') })),
          el('strong', { textContent: money(x.total) }))) : [el('li', { className: 'muted', textContent: 'Bu gün kapatılan hesap yok.' })])));
    } catch (error) {
      records.replaceChildren(el('p', { className: 'notice', textContent: error.message }));
      onError(error);
    }
  }
  day.onchange = () => { dayTotal.hide(); if (day.value) void loadHistory(); };
  // Toplam yalnızca PIN girilince görünür. PIN sunucuda saklanır ve orada denetlenir.
  function totalButton() {
    const label = el('span', { textContent: 'Günün toplamı' });
    const node = el('button', { type: 'button', className: 'secondary day-total' }, label);
    // Tutarlar düğmenin içinde açılır.
    const amount = el('span', { className: 'day-sums', hidden: true });
    node.append(amount);
    const form = el('form', { className: 'pin-form', hidden: true });
    const note = el('p', { className: 'notice', hidden: true });
    note.setAttribute('role', 'status');
    const tell = text => { note.textContent = text; note.hidden = !text; };
    const pinInput = text => {
      const input = el('input', { type: 'password', inputMode: 'numeric', pattern: '[0-9]{4}', maxLength: 4, required: true, autocomplete: 'off' });
      return { input, field: el('label', {}, text, input) };
    };
    const hide = () => { amount.hidden = true; amount.replaceChildren(); form.hidden = true; form.replaceChildren(); tell(''); };
    node.onclick = async () => {
      if (!amount.hidden || !form.hidden) return hide();
      try {
        const setting = (await api('adisyon_pin')) === 'unset';
        const first = pinInput(setting ? 'Yeni PIN belirleyin (4 rakam)' : 'PIN');
        const again = setting ? pinInput('PIN tekrar') : undefined;
        form.replaceChildren(first.field, ...(again ? [again.field] : []),
          el('button', { type: 'submit', textContent: setting ? 'PIN kaydet' : 'Göster' }));
        form.onsubmit = async event => {
          event.preventDefault();
          if (again && again.input.value !== first.input.value) return tell('İki PIN aynı değil.');
          try {
            const result = await api('adisyon_pin', { p_pin: first.input.value, p_set: setting });
            if (result !== 'ok') {
              first.input.value = '';
              return tell(result === 'locked' ? 'Çok fazla yanlış deneme. 5 dakika sonra tekrar deneyin.' : 'PIN yanlış.');
            }
            // Kapatılan hesaplar ekranında seçili günün, masalarda bugünün toplamı.
            const rows = await api('adisyon_history', { p_day: showingHistory ? day.value : today() });
            const sum = list => money(total({ items: list.map(x => ({ price: x.total, qty: 1 })) }));
            const line = (text, list) => el('span', { className: 'day-line' }, el('span', { textContent: text }), el('strong', { textContent: sum(list) }));
            // Veresiye yazılan kısım kasaya girmedi; ayrı satırda gösterilir.
            const paid = rows.map(x => ({ ...x, total: Number(x.total) - Number(x.veresiye || 0) }));
            const owed = rows.map(x => ({ total: Number(x.veresiye || 0) }));
            const other = paid.filter(x => !METHODS[x.method] && x.method !== 'veresiye');
            hide();
            amount.replaceChildren(
              ...Object.entries(METHODS).map(([code, text]) => line(text, paid.filter(x => x.method === code))),
              ...(other.length ? [line('Belirtilmemiş', other)] : []),
              line('Toplam alınan', paid), line('Veresiye yazılan', owed));
            amount.hidden = false;
          } catch (error) { tell(error.message); onError(error); }
        };
        tell('');
        form.hidden = false;
        first.input.focus();
      } catch (error) { tell(error.message); onError(error); }
    };
    return { node, panel: el('div', {}, form, note), hide };
  }

  async function loadBook() {
    try {
      const rows = await api('adisyon_veresiye_list');
      debtorNames = [...new Set(rows.map(x => x.name))];
      const people = new Map();
      rows.forEach(x => {
        const key = x.name.trim().toLocaleLowerCase('tr-TR');
        if (!people.has(key)) people.set(key, { name: x.name, rows: [] });
        people.get(key).rows.push(x);
      });
      const sum = list => money(total({ items: list.map(x => ({ price: x.amount, qty: 1 })) }));
      const entry = x => {
        const actions = el('div', { className: 'debt-actions' });
        const start = () => actions.replaceChildren(button('Ödendi', () => actions.replaceChildren(
          ...Object.entries(METHODS).map(([code, text]) => button(text, () => void act(async () => {
            await api('adisyon_veresiye_paid', { p_id: x.id, p_method: code });
            say(`${x.name}: ${money(Number(x.amount))} veresiye tahsil edildi (${text}).`);
            await loadBook();
          }))), button('Vazgeç', start))));
        start();
        const when = new Date(x.at).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
        return el('li', { className: 'debt' },
          el('span', { textContent: `${when} · ${TABLES.find(t => t.code === x.table)?.name || x.table}` }),
          el('strong', { textContent: money(Number(x.amount)) }), actions);
      };
      book.replaceChildren(...(rows.length ? [
        el('p', { className: 'debt-total', textContent: `Toplam alacak: ${sum(rows)}` }),
        ...[...people.values()].map(person => el('section', {},
          el('h3', { textContent: `${person.name} · ${sum(person.rows)}` }),
          el('ul', { className: 'history' }, ...person.rows.map(entry)))),
      ] : [el('p', { className: 'muted', textContent: 'Ödenmemiş veresiye yok.' })]));
    } catch (error) {
      book.replaceChildren(el('p', { className: 'notice', textContent: error.message }));
      onError(error);
    }
  }

  const say = (message = '') => { status.hidden = !message; status.textContent = message; };
  const orderFor = code => state.orders.find(o => o.table === code);
  const button = (textContent, onclick, className = 'secondary') =>
    el('button', { type: 'button', textContent, onclick, className, disabled: busy });

  async function refresh() {
    const seen = version;
    try {
      const next = await api('adisyon_state');
      // Bu arada yeni dokunuş olduysa eski cevap ekrandakini ezmesin.
      if (pending || seen !== version) return;
      state = next;
      if (refreshError && status.textContent === refreshError) say();
      refreshError = undefined;
      if (root.isConnected) render();
    } catch (error) {
      if (!root.isConnected) return;
      refreshError = error.message;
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

  // Ekran hemen güncellenir; kayıt arkadan sırayla gönderilir.
  function change(product, delta) {
    let order = orderFor(table.code);
    if (!order) state.orders.push(order = { table: table.code, items: [] });
    let item = order.items.find(i => i.menu_id === product.menu_id && Number(i.price) === Number(product.price));
    if (!item) order.items.push(item = { ...product, qty: 0 });
    item.qty += delta;
    order.items = order.items.filter(i => i.qty > 0);
    const p_table = table.code;
    pending++;
    version++;
    say();
    render();
    queue = queue
      .then(() => api('adisyon_change', { p_table, p_menu: product.menu_id, p_delta: delta, ...(delta < 0 || product.fixed ? { p_price: product.price } : {}) }))
      .catch(error => { say(error.message); onError(error); })
      .then(() => { if (!--pending && root.isConnected) return refresh(); });
  }

  function renderTables() {
    const tableButton = t => {
      const sum = total(orderFor(t.code));
      const node = button('', () => { table = t; closing = false; armed = undefined; say(); render(); }, sum ? '' : 'secondary');
      node.append(el('span', { textContent: t.name }), el('small', { textContent: !sum ? (t.code === 'paket' ? 'Yeni satış' : 'Boş') : 'Dolu' }));
      return node;
    };
    // Masalar ekranından hesabın tamamını alır. Ödeme şekli seçilmeden hesap kapanmaz.
    const tile = t => {
      const order = orderFor(t.code);
      const sum = total(order);
      const node = tableButton(t);
      if (role !== 'owner' || !sum) return el('div', { className: 'tile' }, node);
      const close = button('Kapat', () => { armed = { code: t.code, sum }; armedAt = Date.now(); render(); }, 'secondary close-table');
      close.disabled = busy || pending > 0;
      return el('div', { className: 'tile' }, node, close);
    };
    grid.replaceChildren(...[['İç masalar', 'ic-'], ['Dış masalar', 'dis-']].flatMap(([title, prefix]) => [
      el('h3', { className: `area ${prefix}`, textContent: title }),
      el('div', { className: `tables ${prefix}` }, ...TABLES.filter(t => t.code.startsWith(prefix)).map(tile)),
    ]));
    const open = TABLES.map(t => ({ t, order: orderFor(t.code) })).filter(x => total(x.order));
    if (role === 'owner' && open.length) grid.append(closeAll(open));
    const popup = closePopup(open);
    if (popup) grid.append(popup);
  }

  function closeAll(open) {
    const sum = total({ items: open.flatMap(x => x.order.items) });
    const node = button('Tüm masaları kapat', () => { armed = { code: 'all', sum }; armedAt = Date.now(); render(); }, 'secondary close-all');
    node.disabled = busy || pending > 0;
    return node;
  }

  function packageButton(show) {
    const full = total(orderFor('paket'));
    return button(full ? 'Paket satış · Dolu' : 'Paket satış', () => {
      show(false);
      table = TABLES.find(t => t.code === 'paket');
      render();
    }, full ? 'package full' : 'secondary package');
  }

  // Hızlı kapatma: ekranın ortasında küçük pencerede ödeme şekli sorulur.
  function closePopup(open) {
    if (!armed || role !== 'owner') return;
    const all = armed.code === 'all';
    const list = all ? open : open.filter(x => x.t.code === armed.code);
    const sum = total({ items: list.flatMap(x => x.order.items) });
    // Tutar değiştiyse eski pencere kapanır.
    if (!list.length || sum !== armed.sum) { armed = undefined; return; }
    const pay = method => act(async () => {
      let closed = 0;
      let paid = 0;
      try {
        for (const { order } of list) {
          const items = order.items.map(i => ({ menu_id: i.menu_id, price: i.price, qty: i.qty }));
          await api('adisyon_pay', { p_order: order.id, p_items: items, p_payer: '', p_method: method });
          closed++;
          paid += Math.round(total(order) * 100);
        }
      } catch (error) {
        if (!all) throw error;
        throw new Error(`${closed} masa kapatıldı (${money(paid / 100)}), kalanlar açık. ${error.message}`);
      }
      say(all ? `${closed} masa kapatıldı (${METHODS[method]}).` : `${list[0].t.name}: ${money(sum)} alındı (${METHODS[method]}).`);
    });
    const nodes = Object.entries(METHODS).map(([code, text]) => button(text, () => {
      if (Date.now() - armedAt < 500) return; // çift dokunuş seçim sayılmaz
      armed = undefined;
      void pay(code);
    }, 'close-method'));
    nodes.forEach(n => { n.disabled = busy || pending > 0; });
    const cancel = () => button('Vazgeç', () => { armed = undefined; render(); }, 'secondary close-cancel');
    // Toplu kapatma önce onay ister. Tek masada ödeme şeklini seçmek onaydır.
    if (all && !armed.sure) {
      const confirm = el('div', { className: 'close-popup' },
        el('h3', { textContent: 'Tüm masalar kapatılsın mı?' }),
        el('strong', { textContent: `${list.length} masa` }),
        el('p', { textContent: `Toplam ${money(sum)}. Emin misiniz?` }),
        cancel(),
        button('Evet, hepsini kapat', () => {
          if (Date.now() - armedAt < 500) return; // çift dokunuş onay sayılmaz
          armed.sure = true; armedAt = Date.now(); render();
        }, 'close-danger'));
      confirm.setAttribute('role', 'dialog');
      return el('div', { className: 'close-overlay' }, confirm);
    }
    // Ödeme almadan masayı boşaltır; tutar günün toplamına girmez. Yanlış dokunuşa karşı iki kez basılır.
    const drop = () => act(async () => {
      const { t, order } = list[0];
      for (const item of order.items) {
        for (let n = 0; n < item.qty; n++) await api('adisyon_change', { p_table: t.code, p_menu: item.menu_id, p_delta: -1, p_price: item.price });
      }
      say(`${t.name} ödeme alınmadan kapatıldı.`);
    });
    const empty = all ? [] : [button(armed.drop ? 'Tekrar bas: ödeme alınmadan kapat' : 'Masayı kapat (ödeme yok)', () => {
      if (Date.now() - armedAt < 500) return; // çift dokunuş onay sayılmaz
      if (!armed.drop) { armed.drop = true; armedAt = Date.now(); render(); return; }
      armed = undefined;
      void drop();
    }, armed.drop ? 'close-danger' : 'secondary close-empty')];
    empty.forEach(n => { n.disabled = busy || pending > 0; });
    const box = el('div', { className: 'close-popup' },
      el('h3', { textContent: all ? `${list.length} masa` : list[0].t.name }),
      el('strong', { textContent: money(sum) }),
      el('p', { textContent: all ? 'Hepsi nasıl ödendi?' : 'Hesabı aldın mı? Nasıl ödendi?' }),
      ...nodes, ...empty, cancel());
    box.setAttribute('role', 'dialog');
    return el('div', { className: 'close-overlay' }, box);
  }

  function renderDetail() {
    const order = orderFor(table.code);
    const sum = total(order);
    const lines = (order?.items || []).map(item => {
      const product = { menu_id: item.menu_id, name: item.name, price: item.price, fixed: true };
      const plus = button('+', () => change(product, 1));
      // Menüden kalkan veya fiyatı değişen satıra ekleme yapılmaz.
      plus.disabled = busy || !state.menu.some(m => m.id === item.menu_id && Number(m.price) === Number(item.price));
      return el('li', { className: 'reward-row' },
        el('span', { className: 'line-name', textContent: item.name }, ...(role === 'owner' ? [el('small', { textContent: money(item.price * item.qty) })] : [])),
        el('span', { className: 'qty' }, button('−', () => {
          // Personel eksiltirken önce onay verir.
          if (role === 'owner') return change(product, -1);
          removing = { code: table.code, product };
          render();
        }),
          el('strong', { className: 'count', textContent: item.qty }), plus));
    });

    // Sekmeyle kategori seçilir; ürünler büyük düğmelerde, dokunuldukça eklenir.
    const names = [...new Set(state.menu.map(m => m.category))];
    if (!names.includes(category)) category = names.includes('Sıcak İçecekler') ? 'Sıcak İçecekler' : names[0];
    const tabs = el('div', { className: 'tabs' }, ...names.map(name =>
      button(name, () => { category = name; render(); }, name === category ? '' : 'secondary')));
    // Aynı türdekiler art arda gelir, çorbalar her zaman en sonda.
    const rank = m => (m.name.toLocaleLowerCase('tr-TR').includes('çorba') ? GROUPS.length : GROUPS.findIndex(([title]) => title === groupOf(m.name)));
    const shown = state.menu.filter(m => m.category === category).sort((a, b) => rank(a) - rank(b));
    const tiles = shown.map(m => {
      const count = (order?.items || []).filter(i => i.menu_id === m.id).reduce((n, i) => n + i.qty, 0);
      const node = button('', () => change({ menu_id: m.id, name: m.name, price: m.price }, 1),
        count ? 'secondary chosen' : 'secondary');
      node.append(el('span', { textContent: m.name }), el('small', { textContent: money(m.price) }));
      if (count) node.append(el('b', { textContent: count }));
      node.dataset.tur = groupOf(m.name);
      return node;
    });
    const products = el('div', { className: category === 'Yemekler' ? 'products by-type' : 'products' }, ...tiles);

    const head = el('div', { className: 'order-head' },
      button('← Geri', () => { moving = removing = undefined; table = undefined; asking = lastPaid = undefined; say(); render(); }),
      el('h3', { textContent: table.name }),
      ...(role === 'owner' ? [el('strong', { className: 'order-total', textContent: money(sum) })] : []));
    // Garson yalnızca ürün ekler ve çıkarır; hesabı yönetici alır.
    if (role === 'owner' && sum && !closing) {
      const node = button(pending ? 'Kaydediliyor…' : 'Hesap al', () => { closing = true; render(); }, 'pay');
      node.disabled = busy || pending > 0;
      // Hesap al, toplam tutarın hemen yanında durur.
      head.querySelector('.order-total').before(node);
    }
    const list = el('ul', { className: 'history' },
      ...(lines.length ? lines : [el('li', { className: 'muted', textContent: 'Henüz ürün yok.' })]));
    // Müşteri yer değiştirince hesap başka masaya aktarılır.
    const move = sum && !closing ? button('⇄ Masayı değiştir', () => { moving = { from: table.code }; render(); }, 'secondary move-table') : undefined;
    if (move) move.disabled = busy || pending > 0;
    detail.replaceChildren(head, ...(removing?.code === table.code ? [removePopup()] : []), ...(move ? [move] : []), ...(moving?.from === table.code && sum && !closing ? [movePopup()] : []), ...(closing ? [asking ? pointsBox(asking) : sum ? closeBox(order) : el('p', { className: 'paid', textContent: 'Hesabın tamamı alındı.' }), ...(!asking && lastPaid?.code === table.code ? [pointsButton()] : [])] : [tabs, products, list]));
  }

  function removePopup() {
    const { product } = removing;
    const yes = button('Evet, eksilt', () => {
      removing = undefined;
      change(product, -1);
      render();
    }, 'close-danger');
    yes.disabled = busy;
    const box = el('div', { className: 'close-popup' },
      el('h3', { textContent: `${table.name} · ${product.name}` }),
      el('p', { textContent: '1 adet çıkarılsın mı? Emin misiniz?' }),
      button('Vazgeç', () => { removing = undefined; render(); }, 'secondary close-cancel'),
      yes);
    box.setAttribute('role', 'dialog');
    return el('div', { className: 'close-overlay' }, box);
  }

  function movePopup() {
    const from = table;
    const go = (to, merge) => {
      moving = undefined;
      void act(async () => {
        await api('adisyon_move', { p_from: from.code, p_to: to.code, p_merge: merge });
        table = to;
        say(`${from.name} hesabı ${to.name} masasına aktarıldı.`);
      });
    };
    const cancel = button('Vazgeç', () => { moving = undefined; render(); }, 'secondary close-cancel');
    const target = moving.to;
    let body;
    if (target) {
      body = [el('p', { textContent: `${target.name} dolu. İki masanın hesabı birleşsin mi?` }),
        button('Evet, birleştir', () => go(target, true), 'close-method'), cancel];
    } else {
      body = [el('p', { textContent: 'Hangi masaya geçtiler?' }),
        el('div', { className: 'move-grid' }, ...TABLES.filter(t => t.code !== from.code && (role === 'owner' || t.code !== 'paket')).map(t => {
          const full = total(orderFor(t.code));
          const node = button(t.name, () => { if (full) { moving.to = t; render(); } else go(t, false); }, full ? 'full' : 'secondary');
          if (full) node.append(el('small', { textContent: 'Dolu' }));
          return node;
        })), cancel];
    }
    const box = el('div', { className: 'close-popup' }, el('h3', { textContent: `${from.name} hesabını aktar` }), ...body);
    box.setAttribute('role', 'dialog');
    return el('div', { className: 'close-overlay' }, box);
  }

  // Alınan ödemenin puanı: üye adı yazılır ya da puansız geçilir.
  function pointsBox({ sum, tableName }) {
    const points = Math.floor(sum / 10);
    const name = el('input', { maxLength: 80, autocomplete: 'off', placeholder: 'İsim yazmaya başlayın' });
    const list = el('div', { className: 'suggestions' });
    const summary = el('p');
    let picked;
    const member = () => {
      if (picked) return picked;
      const typed = fold(name.value);
      if (!typed) return undefined;
      const byUser = members.find(m => fold(m.username) === typed);
      const byName = members.filter(m => fold(m.full_name) === typed);
      return byUser || (byName.length === 1 ? byName[0] : undefined);
    };
    const add = button('Puan ekle', () => {
      const found = member();
      if (!found) return;
      const who = found.full_name || found.username;
      void act(async () => {
        const done = `${tableName}: ${money(sum)} alındı.`;
        try {
          await addPoints(found.id, points, `${money(sum)} alışveriş – ${tableName}`);
          say(`${done} ${who}: +${points} puan.`);
        } catch {
          say(`${done} Puan doğrulanamadı. ${who} üyesinin puan geçmişine bakın; yoksa ${points} puanı elle ekleyin.`);
        }
        lastPaid = undefined;
        finishPoints();
      });
    }, 'pay add-points');
    const update = () => {
      const found = member();
      // Bir isim seçilmedikçe benzer üyeler görünür kalır; yanlış kişiye puan gitmesin.
      const near = picked ? [] : suggest(members, name.value).filter(m => m !== found);
      list.replaceChildren(...near.map(m => button(
        m.full_name ? `${m.full_name} · ${m.username}` : m.username,
        () => { picked = m; name.value = m.full_name || m.username; update(); })));
      summary.textContent = found
        ? `${found.full_name || found.username} (${found.username}) üyesine ${points} puan eklenecek.`
        : name.value.trim() && !near.length ? 'Bu isme yakın üye bulunamadı.' : '';
      add.disabled = busy || !found;
    };
    name.oninput = () => { picked = undefined; update(); };
    update();
    const box = el('div', { className: 'close-box' },
      el('div', { className: 'running' }, el('span', { textContent: `Ödeme alındı · ${points} puan` }), el('strong', { textContent: money(sum) })),
      el('label', {}, 'Puan kimin?', name), list, summary, add,
      button('Vazgeç', () => { asking = undefined; render(); }, 'secondary skip-points'));
    // Müşteri hesabı ödedikten sonra üye olabilir: bu ekran açıkken liste yenilenir.
    const known = () => JSON.stringify(members.map(m => [m.id, m.full_name, m.username]));
    const timer = setInterval(async () => {
      if (!box.isConnected) return clearInterval(timer);
      if (busy || document.hidden) return;
      const before = known();
      members = await loadMembers().catch(() => members);
      // Liste değişmediyse düğmeler yeniden çizilmez; dokunuş boşa gitmez.
      if (known() === before) return;
      if (picked) picked = members.find(m => m.id === picked.id);
      update();
    }, 3000);
    return box;
  }

  // Masada ürün kaldıysa hesap ekranında kalınır, kalmadıysa masalara dönülür.
  function finishPoints() {
    asking = undefined;
    if (!state.orders.some(o => o.table === table?.code && o.items.length)) { table = undefined; closing = false; }
  }

  function pointsButton() {
    const node = button(`Puan ekle (${Math.floor(lastPaid.sum / 10)} puan)`, () => void (async () => {
      const paid = lastPaid;
      if (loadMembers) members = await loadMembers().catch(() => members);
      if (lastPaid !== paid) return;
      asking = paid;
      render();
    })(), 'secondary ask-points');
    node.disabled = busy;
    return node;
  }

  function closeBox(order) {
    const box = el('div', { className: 'close-box' });
    const picks = order.items.map(item => ({ item, qty: 0 }));
    const confirm = button('', () => {}, 'pay');
    const amount = el('strong');
    const running = el('div', { className: 'running' }, el('span', { textContent: 'Bu kişinin hesabı' }), amount);
    running.setAttribute('aria-live', 'polite');
    // Ödeme türü seçilmeden hesap alınmaz.
    let method;
    const choices = Object.entries(METHODS).map(([code, text]) => {
      const node = button(text, () => {
        method = code;
        choices.forEach(c => {
          c.node.classList.toggle('secondary', c.code !== method);
          c.node.setAttribute('aria-pressed', String(c.code === method));
        });
        update();
      });
      node.setAttribute('aria-pressed', 'false');
      return { code, node };
    });
    const methods = el('div', { className: 'methods' }, el('span', { textContent: 'Ödeme şekli' }), ...choices.map(c => c.node));
    const selected = () => total({ items: picks.map(p => ({ price: p.item.price, qty: p.qty })) });
    // Veresiye: kime yazılacağı ve tutarı burada belirlenir.
    let onCredit = false;
    let typedAmount = false;
    const names = el('datalist', { id: 'veresiye-adlari' }, ...debtorNames.map(n => el('option', { value: n })));
    const debtor = el('input', { maxLength: 80, autocomplete: 'off' });
    debtor.setAttribute('list', 'veresiye-adlari');
    const debt = el('input', { type: 'number', inputMode: 'decimal', min: '0.01', step: '0.01' });
    const rest = el('p', { className: 'muted' });
    const fields = el('div', { className: 'credit-fields', hidden: true },
      el('label', {}, 'Veresiye kime ait?', debtor), names, el('label', {}, 'Veresiye tutarı (₺)', debt), rest);
    const toggle = button('Veresiye', () => {
      onCredit = !onCredit;
      fields.hidden = !onCredit;
      toggle.classList.toggle('chosen', onCredit);
      toggle.setAttribute('aria-pressed', String(onCredit));
      typedAmount = false;
      update();
      if (onCredit) debtor.focus();
    }, 'secondary credit-toggle');
    const credit = el('div', { className: 'credit' }, toggle, fields);
    const cents = value => Math.round(value * 100);
    debtor.oninput = () => update();
    debt.oninput = () => { typedAmount = true; update(); };
    const update = () => {
      const sum = selected();
      amount.textContent = money(sum);
      if (!onCredit) {
        confirm.textContent = sum && !method ? 'Ödeme şeklini seçin' : `${money(sum)} alındı`;
        confirm.disabled = busy || !sum || !method;
        return;
      }
      if (!typedAmount) debt.value = sum || '';
      const owed = Number(debt.value);
      const left = (cents(sum) - cents(owed)) / 100;
      const valid = sum > 0 && owed > 0 && left >= 0;
      rest.textContent = !sum ? 'Önce ürünleri seçin.' : left < 0 ? 'Tutar hesaptan büyük olamaz.'
        : valid && left > 0 ? `Kalan ${money(left)} için ödeme şekli seçin.` : '';
      confirm.textContent = !valid ? 'Veresiye tutarını yazın' : !debtor.value.trim() ? 'Kime ait olduğunu yazın'
        : !left ? `${money(owed)} veresiye yaz` : !method ? 'Kalan için ödeme şeklini seçin' : `${money(left)} alındı, ${money(owed)} veresiye`;
      confirm.disabled = busy || !valid || !debtor.value.trim() || (left > 0 && !method);
    };
    // Ürüne her dokunuşta bir tanesi bu kişinin hesabına geçer ve toplanır.
    const rows = picks.map(pick => {
      const label = el('span', { textContent: pick.item.name });
      const info = el('small');
      const add = button('', () => step(1), 'secondary take');
      const undo = button('−', () => step(-1), 'secondary minus');
      undo.setAttribute('aria-label', `${pick.item.name} eksilt`);
      add.append(label, info);
      const draw = () => {
        info.textContent = `Kalan ${pick.item.qty - pick.qty} · Alınan ${pick.qty}`;
        add.classList.toggle('chosen', pick.qty > 0);
        add.disabled = busy || pick.qty >= pick.item.qty;
        undo.disabled = busy || !pick.qty;
      };
      const step = delta => {
        pick.qty = Math.min(pick.item.qty, Math.max(0, pick.qty + delta));
        draw();
        update();
      };
      box.append(el('div', { className: 'reward-row pick' }, add, undo));
      return { pick, draw };
    });
    rows.forEach(r => r.draw());
    box.append(button('Tümünü seç', () => {
      rows.forEach(r => { r.pick.qty = r.pick.item.qty; r.draw(); });
      update();
    }, 'secondary select-all'));
    confirm.onclick = () => {
      const sum = selected();
      const items = picks.filter(p => p.qty).map(p => ({ menu_id: p.item.menu_id, price: p.item.price, qty: p.qty }));
      const tableName = table.name;
      const tableCode = table.code;
      const owed = onCredit ? Number(debt.value) : 0;
      const name = debtor.value.trim();
      const paid = (cents(sum) - cents(owed)) / 100;
      void act(async () => {
        if (owed) {
          await api('adisyon_pay_veresiye', { p_order: order.id, p_items: items, p_name: name, p_amount: owed, p_method: paid ? method : null });
          say(`${tableName}: ${name} adına ${money(owed)} veresiye yazıldı${paid ? `, ${money(paid)} alındı (${METHODS[method]})` : ''}.`);
          debtorNames = [...new Set([...debtorNames, name])];
        } else {
          await api('adisyon_pay', { p_order: order.id, p_items: items, p_payer: '', p_method: method });
          say(`${tableName}: ${money(sum)} alındı (${METHODS[method]}).`);
        }
        // Puan kendiliğinden sorulmaz; alınan para için "Puan ekle" düğmesi çıkar.
        lastPaid = addPoints && Math.floor(paid / 10) ? { sum: paid, tableName, code: tableCode } : undefined;
      });
    };
    update();
    box.append(running, methods, ...(role === 'owner' ? [credit] : []), confirm, button('Vazgeç', () => { closing = false; render(); }));
    return box;
  }

  let category;
  function render() {
    const show = (more_, past = false, debt = false) => {
      dayTotal?.hide(); showingMore = more_; showingHistory = past; showingBook = debt;
      table = undefined; asking = lastPaid = undefined; closing = false; armed = undefined; moving = undefined; say(); render();
    };
    const tab = (textContent, chosen, action) => button(textContent, action, chosen ? '' : 'secondary');
    views.replaceChildren(
      Object.assign(tab('Masalar', !showingMore, () => show(false)), { name: 'nav-tables' }),
      Object.assign(tab('Diğer', showingMore, () => show(true)), { name: 'nav-more' }),
      // Paket satış, sekmelerin yanında uzun düğmedir.
      ...(role === 'owner' ? [packageButton(show)] : []));
    more.replaceChildren(
      tab('Kapatılan hesaplar', showingHistory, () => { show(true, true); day.value = today(); void loadHistory(); }),
      tab('Veresiye defteri', showingBook, () => {
        show(true, false, true);
        book.replaceChildren(el('p', { className: 'muted', textContent: 'Yükleniyor…' }));
        void loadBook();
      }),
      ...(dayTotal ? [dayTotal.node] : []));
    if (table) dayTotal?.hide();
    // Masa açıkken üstteki düğmeler gizlenir; geri dönmek için Geri düğmesi yeterli.
    views.hidden = Boolean(table);
    more.hidden = !showingMore;
    tools.hidden = !showingMore || showingHistory || showingBook;
    history.hidden = !showingHistory;
    book.hidden = !showingBook;
    grid.hidden = showingMore || Boolean(table);
    detail.hidden = showingMore || !table;
    if (showingMore) return;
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
        const lower = text => text.trim().toLocaleLowerCase('tr-TR');
        const known = state.menu.find(m => lower(m.category) === lower(f.category.value));
        await api('adisyon_save_product', {
          p_name: f.name.value, p_category: known?.category ?? f.category.value, p_price: Number(f.price.value), p_active: !f.hidden.checked,
        });
        say('Ürün kaydedildi.');
        form.reset();
      });
    };
    tools.append(el('details', {}, el('summary', { textContent: 'Menü ve fiyat düzenle' }), form));

    // Personelin eklediği ve çıkardığı ürünler küçük bir pencerede anlık görünür.
    const feed = el('ul');
    const popup = el('div', { className: 'staff-feed', hidden: true });
    const open = el('button', { type: 'button', className: 'secondary staff-open', textContent: 'Personel hareketleri' });
    let feedTimer, busy = false;
    const closeFeed = () => { popup.hidden = true; clearInterval(feedTimer); };
    const loadFeed = async () => {
      if (!popup.isConnected) return clearInterval(feedTimer);
      if (document.hidden || busy) return;
      busy = true;
      try {
        const rows = await api('adisyon_staff_activity');
        feed.replaceChildren(...(rows.length ? rows.map(x => el('li', { className: x.delta < 0 ? 'removed' : '' },
          el('small', { textContent: new Date(x.at).toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit' }) }),
          el('span', { textContent: `${TABLES.find(t => t.code === x.table)?.name || x.table} · ${x.name}` }),
          el('strong', { textContent: x.delta < 0 ? 'Çıkardı' : x.delta > 0 ? 'Ekledi' : '' })))
          : [el('li', { textContent: 'Bugün personel hareketi yok.' })]));
      } catch (error) {
        feed.replaceChildren(el('li', { textContent: error.message }));
        onError(error);
      } finally { busy = false; }
    };
    open.onclick = () => {
      if (!popup.hidden) return closeFeed();
      popup.hidden = false;
      feed.replaceChildren(el('li', { textContent: 'Yükleniyor…' }));
      void loadFeed();
      feedTimer = setInterval(loadFeed, 1000);
    };
    popup.append(el('header', {}, el('b', { textContent: 'Personel hareketleri' }),
      el('button', { type: 'button', textContent: 'Kapat', onclick: closeFeed })), feed);
    // Pencere açık kalırsa masalar ekranında da görünür.
    tools.append(open);
    root.append(popup);

    // Personel "personel" adı ve tek kullanımlık PIN ile girer. Girişte PIN hemen yenilenir.
    const todayPin = el('strong', { textContent: '…' });
    const staffBox = el('details', {}, el('summary', { textContent: 'Personel giriş PIN’i' }),
      el('p', { className: 'today-pin' }, 'Kullanıcı adı: personel', todayPin),
      el('p', { className: 'muted', textContent: 'PIN tek kullanımlıktır: biri girince hemen yenisi çıkar. Her sabah 06:00’da personel girişleri kapanır.' }));
    let pinTimer, reading = false;
    const readPin = async () => {
      if (!staffBox.isConnected || !staffBox.open) return clearInterval(pinTimer);
      if (document.hidden || reading) return;
      reading = true;
      try { todayPin.textContent = (await api('adisyon_staff_today_pin')) || 'henüz atanmadı'; }
      catch (error) { todayPin.textContent = 'okunamadı'; onError(error); }
      finally { reading = false; }
    };
    // Bölüm açık kaldıkça PIN güncel tutulur.
    staffBox.ontoggle = () => {
      clearInterval(pinTimer);
      if (!staffBox.open) return;
      todayPin.textContent = '…';
      void readPin();
      pinTimer = setInterval(readPin, 2000);
    };
    tools.append(staffBox);

    // Üye, puan, menü ve satış kayıtlarının bir kopyasını cihaza indirir. PIN ister.
    const backup = el('form', { className: 'announcement-form' });
    backup.innerHTML = `
      <div class="field"><label>PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label></div>
      <button type="submit">İndir</button>
      <p class="notice" role="status" hidden></p>`;
    const result = backup.querySelector('p');
    const report = text => { result.textContent = text; result.hidden = false; };
    backup.onsubmit = async event => {
      event.preventDefault();
      try {
        const data = await api('adisyon_yedek', { p_pin: backup.elements.pin.value });
        backup.reset();
        if (data.durum !== 'ok') {
          return report(data.durum === 'locked' ? 'Çok fazla yanlış deneme. 5 dakika sonra tekrar deneyin.'
            : data.durum === 'unset' ? 'Önce "Günün toplamı" ile PIN belirleyin.' : 'PIN yanlış.');
        }
        // Düz metin (.txt): tablet bu türü açabiliyor ve paylaşabiliyor.
        const file = new File([JSON.stringify(data, null, 1)], `soylukafe-yedek-${today()}.txt`, { type: 'text/plain' });
        const url = URL.createObjectURL(file);
        const link = el('a', { href: url, download: file.name });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 600000);
        report('Yedek indirildi. Bulamazsanız aşağıdaki düğmeyle Drive’a kaydedin.');
        backup.querySelector('.share-backup')?.remove();
        if (navigator.canShare?.({ files: [file] })) {
          backup.append(el('button', { type: 'button', className: 'share-backup', textContent: 'Drive’a kaydet / Paylaş',
            onclick: () => navigator.share({ files: [file] }).catch(error => {
              if (error.name !== 'AbortError') report('Paylaşılamadı. İndirilenler klasörüne bakın.');
            }) }));
        }
      } catch (error) { report(error.message); onError(error); }
    };
    tools.append(el('details', {}, el('summary', { textContent: 'Yedeği indir' }), backup));
  }

  render();
  void refresh().then(async () => {
    if (loadMembers) members = await loadMembers().catch(() => []);
    // Daha önce veresiye yazılan isimler önerilir.
    if (role === 'owner') debtorNames = [...new Set((await api('adisyon_veresiye_list').catch(() => [])).map(x => x.name))];
  });
  // Diğer cihazdaki siparişler görünsün. Hesap kapatılırken ekran yenilenmez.
  const timer = setInterval(() => {
    if (!root.isConnected) return clearInterval(timer);
    if (!busy && !pending && !closing && !document.hidden) void refresh();
  }, 7000);
}
