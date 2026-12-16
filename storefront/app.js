import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { createAccount } from './account.js';

// Used only for the basket preview. The database works out the real total and bonus.
const BONUS_FROM = 500000, BONUS_RATE = 0.05, MAX_QTY = 20, LOW_STOCK = 10;
const ORDER = ['Phones & Tablets', 'Computers', 'Gaming', 'Audio', 'TV & Home', 'Accessories'];
const TINT = { 'Phones & Tablets': 'sky', Computers: 'sand', Gaming: 'rose', Audio: 'mint', 'TV & Home': 'sky', Accessories: 'sand' };

const $ = id => document.getElementById(id);
const naira = n => '₦' + Number(n).toLocaleString('en-NG');
const slug = s => s.toLowerCase().replace(/[^a-z]+/g, '-');
const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in node && k !== 'list' ? (node[k] = v) : node.setAttribute(k, v);
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
};
const store = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };

let who = '', products = [], basket = new Map(), details = { name: '', email: '', phone: '' }, requestId = null, sending = false, receipt = null, useCredit = false;

// A signed-in customer's requests carry their own sign-in, so the database knows who is asking.
async function api(path, options = {}) {
  const token = await account.token();
  const reply = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...options, headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(15000) });
  const body = await reply.json().catch(() => null);
  if (!reply.ok) throw Object.assign(new Error(body?.message ?? 'Request failed'), { shown: body?.code === 'P0001' });
  return body;
}

const account = createAccount({ el, naira, $, say: text => say(text), api, closeOther: () => $('basket').close(), url: SUPABASE_URL, key: SUPABASE_KEY, onChange: me => {
  const now = me ? `${me.email} ${me.credit_ngn}` : '';
  if (now === who) return;   // nothing that affects the basket has changed
  who = now;
  if (me) details = { name: details.name || me.name, email: me.email, phone: details.phone || me.phone };
  else details.email = '';
  useCredit = false; requestId = null;
  if ($('basket').open && !sending) drawBasket();
} });

// Products
async function load() {
  $('shop').replaceChildren(el('p', { className: 'state' }, 'Loading products…'));
  try {
    products = await api('products?select=id,name,category,description,price_ngn,stock,image_url&order=id');
  } catch {
    const again = el('button', { className: 'button', type: 'button', onclick: load }, 'Try again');
    return $('shop').replaceChildren(el('div', { className: 'state' }, el('p', {}, 'The products did not load. Check your connection and try again.'), again));
  }
  const saved = store.get('voltedge-basket');
  basket = new Map((Array.isArray(saved) ? saved : []).filter(([id, q]) => products.some(p => p.id === id) && Number.isInteger(q) && q > 0 && q <= MAX_QTY));
  const groups = [...new Set([...ORDER, ...products.map(p => p.category)])].filter(c => products.some(p => p.category === c));
  $('categories').replaceChildren(...groups.map(c => el('li', {}, el('a', { href: '#' + slug(c) }, c))));
  $('shop').replaceChildren(...groups.map(c => el('section', { className: 'group', id: slug(c) }, el('h2', {}, c), el('ul', { className: 'products' }, ...products.filter(p => p.category === c).map(card)))));
  refresh();
}

function card(p) {
  const low = p.stock <= LOW_STOCK;
  return el('li', { className: 'product' },
    el('div', { className: 'art', style: `background: var(--${TINT[p.category] ?? 'sky'})` }, el('img', { src: p.image_url, alt: '', width: 400, height: 300, loading: 'lazy' })),
    el('h3', {}, p.name), el('p', { className: 'about' }, p.description), el('p', { className: 'price' }, naira(p.price_ngn)),
    el('p', { className: low ? 'stock low' : 'stock' }, p.stock === 0 ? 'Out of stock' : low ? `Only ${p.stock} left` : `${p.stock} in stock`),
    el('button', { type: 'button', id: 'add-' + p.id, onclick: () => { change(p.id, 1); say(`${p.name} added to your basket.`); } }));
}

// Basket
const say = text => { $('announce').textContent = ''; setTimeout(() => { $('announce').textContent = text; }, 50); };
const lines = () => products.filter(p => basket.has(p.id)).map(p => ({ ...p, quantity: basket.get(p.id) }));
const credit = () => useCredit ? Math.min(account.me?.credit_ngn ?? 0, total()) : 0;
const total = () => lines().reduce((sum, l) => sum + l.price_ngn * l.quantity, 0);

function change(id, by) {
  const next = Math.min(MAX_QTY, (basket.get(id) ?? 0) + by);
  next > 0 ? basket.set(id, next) : basket.delete(id);
  requestId = null; receipt = null;
  store.set('voltedge-basket', [...basket]);
  refresh();
}

function refresh() {
  const count = [...basket.values()].reduce((a, b) => a + b, 0);
  $('basket-count').textContent = count;
  $('open-basket').setAttribute('aria-label', `Basket, ${count} ${count === 1 ? 'item' : 'items'}`);
  for (const p of products) {
    const button = $('add-' + p.id), q = basket.get(p.id);
    button.className = q ? 'in' : '';
    button.replaceChildren(q ? `In basket (${q}), add another` : 'Add to basket', el('span', { className: 'visually-hidden' }, `: ${p.name}`));
  }
  if ($('basket').open) drawBasket();
}

function meter(sum) {
  const earned = sum >= BONUS_FROM;
  return el('div', { className: earned ? 'meter earned' : 'meter' },
    el('div', { className: 'track', 'aria-hidden': 'true' }, el('span', { style: `width: ${Math.min(100, sum / BONUS_FROM * 100)}%` })),
    el('p', {}, earned ? `You qualify for ${naira(Math.round(sum * BONUS_RATE))} in store credit` : `Add ${naira(BONUS_FROM - sum)} more to get 5% back`),
    el('small', {}, earned ? 'It stays pending until we confirm your payment.' : 'Orders of ₦500,000 or more earn store credit.'));
}

function drawBasket() {
  const focused = document.activeElement?.id, body = $('basket-body');
  $('basket-title').textContent = receipt ? 'Order received' : 'Your basket';
  if (receipt) return body.replaceChildren(done());
  if (!basket.size) return body.replaceChildren(el('p', {}, 'Your basket is empty. Close it and add a product to start an order.'));
  const rows = lines().map(l => el('div', { className: 'line' },
    el('img', { src: l.image_url, alt: '', style: `background: var(--${TINT[l.category] ?? 'sky'})` }), el('strong', {}, l.name), el('span', { className: 'sum' }, naira(l.price_ngn * l.quantity)),
    el('div', { className: 'controls' },
      el('button', { type: 'button', className: 'step', id: 'less-' + l.id, 'aria-label': `One fewer ${l.name}`, onclick: () => change(l.id, -1), disabled: sending }, '−'),
      el('span', { className: 'qty' }, el('span', { className: 'visually-hidden' }, 'Quantity '), String(l.quantity)),
      el('button', { type: 'button', className: 'step', id: 'more-' + l.id, 'aria-label': `One more ${l.name}`, onclick: () => change(l.id, 1), disabled: sending || l.quantity >= MAX_QTY }, '+'),
      el('button', { type: 'button', className: 'link', 'aria-label': `Remove ${l.name}`, onclick: () => { change(l.id, -MAX_QTY); say(`${l.name} removed.`); $('basket-title').focus(); }, disabled: sending }, 'Remove')),
    l.quantity > l.stock ? el('p', { className: 'warn' }, `We have ${l.stock} in stock. You can still order ${l.quantity}, and our team will check before confirming.`) : null));
  const due = total() - credit();
  body.replaceChildren(...rows,
    ...(credit() ? [el('p', { className: 'sum-row' }, 'Total ', el('b', {}, naira(total()))), el('p', { className: 'sum-row' }, 'Store credit ', el('b', {}, '−' + naira(credit())))] : []),
    el('p', { className: 'total' }, credit() ? 'To pay ' : 'Total ', el('b', {}, naira(due))), meter(due), creditChoice(), form());
  if (focused && $(focused)) $(focused).focus();
}

function creditChoice() {
  if (!account.ready) return '';
  if (!account.me) return el('p', { className: 'ask' }, 'Have store credit? ', el('button', { type: 'button', className: 'text-button', disabled: sending, onclick: () => { $('basket').close(); account.open(); } }, 'Sign in to use it'));
  const have = account.me.credit_ngn;
  if (!have) return '';
  const amount = Math.min(have, total());
  return el('label', { className: 'choice' },
    el('input', { type: 'checkbox', id: 'use-credit', checked: useCredit, disabled: sending, onchange: e => { useCredit = e.target.checked; requestId = null; drawBasket(); } }),
    el('span', {}, el('strong', {}, `Use ${naira(amount)} of store credit`), `You have ${naira(have)}. Leave this unticked to keep it for later.`));
}

// Checkout
const FIELDS = [
  ['name', 'Full name', 'text', 'name', v => v.trim().length > 1 || 'Enter your full name.'],
  ['email', 'Email address', 'email', 'email', v => /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[a-z]{2,}$/i.test(v.trim()) || 'Enter an email address like name@example.com.'],
  ['phone', 'Phone number', 'tel', 'tel', v => /^\+?[0-9]{10,15}$/.test(v.replace(/[^0-9+]/g, '')) || 'Enter a phone number like 0803 123 4567.'],
];

function form() {
  const node = el('form', { noValidate: true, onsubmit: submit }, el('h3', {}, 'Your details'),
    ...FIELDS.map(([key, label, type, auto]) => el('div', { className: 'field' }, el('label', { htmlFor: key }, label),
      el('input', { id: key, name: key, type, autocomplete: auto, value: details[key], maxLength: key === 'email' ? 254 : 100, disabled: sending, readOnly: key === 'email' && Boolean(account.me), 'aria-describedby': key + '-error', oninput: e => { details[key] = e.target.value; requestId = null; } }),
      key === 'email' ? el('p', { className: 'hint' }, account.me ? 'You are signed in with this address.' : 'Use an address you own. Your confirmation goes here.') : null,
      el('p', { className: 'error', id: key + '-error' }))),
    el('p', { className: 'error', id: 'form-error', role: 'alert' }),
    el('button', { className: 'button', type: 'submit', id: 'place', disabled: sending }, sending ? 'Placing order…' : 'Place order'),
    el('p', { className: 'hint after' }, 'You will not be asked for payment.'));
  return node;
}

async function submit(event) {
  event.preventDefault();
  if (sending) return;
  let first = null;
  for (const [key, , , , check] of FIELDS) {
    const result = check(details[key]), bad = result !== true;
    $(key + '-error').textContent = bad ? result : '';
    $(key).setAttribute('aria-invalid', bad);
    if (bad && !first) first = $(key);
  }
  if (first) return first.focus();
  requestId ??= crypto.randomUUID();     // kept for retries, so one checkout is never saved twice
  sending = true; drawBasket();
  try {
    const bought = lines();
    const saved = await api('rpc/place_order', { method: 'POST', body: JSON.stringify({ p_request_id: requestId, p_name: details.name, p_email: details.email, p_phone: details.phone, p_items: bought.map(l => ({ product_id: l.id, quantity: l.quantity })), p_use_credit: useCredit }) });
    receipt = { ...saved, bought, email: details.email.trim() };
    useCredit = false; account.refresh();
    basket.clear(); store.set('voltedge-basket', []); requestId = null; sending = false;
    refresh(); $('basket').scrollTop = 0; $('basket-title').focus(); say('Order received.');
  } catch (error) {
    sending = false; drawBasket();
    $('form-error').textContent = error.shown ? error.message : 'Your order was not confirmed. Check your connection and press Place order again. You will not be charged or sent two orders.';
    $('place').focus();
  }
}

function done() {
  const row = (a, b) => el('div', {}, el('dt', {}, a), el('dd', {}, b));
  return el('div', { className: 'done' },
    el('p', {}, receipt.amount_due_ngn === 0 ? 'Thank you. Your order is saved. Your store credit covers it, and our team will confirm it.' : 'Thank you. Your order is saved and waiting for payment to be confirmed.'),
    el('div', { className: 'ref' }, 'Order reference', el('b', {}, receipt.reference)),
    el('dl', {}, ...receipt.bought.map(l => row(`${l.quantity} × ${l.name}`, naira(l.price_ngn * l.quantity))), row('Total', naira(receipt.total_ngn)),
      ...(receipt.credit_used_ngn > 0 ? [row('Store credit used', '−' + naira(receipt.credit_used_ngn)), row('To pay', naira(receipt.amount_due_ngn))] : []), row('Payment', receipt.amount_due_ngn === 0 ? 'Nothing to pay' : 'Pending'),
      receipt.bonus_ngn > 0 ? row('Store credit earned', `${naira(receipt.bonus_ngn)}, pending`) : null),
    el('p', {}, `We will email the details to ${receipt.email}.`),
    receipt.bonus_ngn > 0 ? el('p', {}, 'Your store credit becomes active only after your payment is confirmed.') : null,
    receipt.bonus_ngn > 0 && account.ready && !account.me ? el('p', {}, 'To use it on a later order, ', el('button', { type: 'button', className: 'text-button', onclick: () => { const { email } = receipt; $('basket').close(); account.open('join', email); } }, 'create an account'), ' with this email address.') : null,
    el('button', { className: 'button', type: 'button', onclick: () => $('basket').close() }, 'Continue shopping'));
}

$('open-basket').onclick = () => { $('basket').showModal(); drawBasket(); $('basket-title').focus(); };
$('close-basket').onclick = () => $('basket').close();
$('basket').onclick = e => { if (e.target === $('basket')) $('basket').close(); };
$('basket').onclose = () => { receipt = null; };
load();
account.start();
