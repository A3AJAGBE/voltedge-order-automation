// Customer accounts. Supabase Auth checks passwords and sends the emails; this file only shows the forms.
const MIN_PASSWORD = 10;
const STATUS = { RECEIVED: 'Received', UNDER_REVIEW: 'Being checked by our team', INCOMPLETE: 'Waiting for your details', APPROVED: 'Approved', CANCELLED: 'Cancelled' };
const ERRORS = {
  invalid_credentials: 'The email address or password is not right. Check both and try again.',
  email_not_confirmed: 'Confirm your email address first. Open the link we sent you, then sign in.',
  weak_password: `Choose a stronger password, with at least ${MIN_PASSWORD} characters.`,
  same_password: 'Choose a password that is different from your current one.',
  over_email_send_rate_limit: 'Too many emails were requested. Wait a few minutes, then try again.',
  over_request_rate_limit: 'Too many attempts. Wait a few minutes, then try again.',
  signup_disabled: 'New accounts are not open at the moment.',
};

export function createAccount({ el, naira, $, say, api, closeOther, url, key, onChange }) {
  const client = globalThis.supabase?.createClient(url, key)?.auth;
  let view = 'signin', typed = '', typedName = '', session = null, failed = false;
  const account = { me: null, ready: Boolean(client), token: async () => client ? (await client.getSession()).data.session?.access_token : null, refresh, open, start };
  const home = () => location.origin + location.pathname;

  async function start() {
    if (!client) { $('open-account').hidden = true; return; }
    const problem = new URLSearchParams(location.hash.slice(1)).get('error_code');
    client.onAuthStateChange((event, now) => {
      const changed = session?.user?.id !== now?.user?.id;
      session = now;
      if (event === 'PASSWORD_RECOVERY') { view = 'newpassword'; setTimeout(show); }
      // Supabase asks that its own calls are not awaited inside this callback.
      if (changed) setTimeout(refresh);
    });
    if (problem) { history.replaceState(null, '', home()); view = 'expired'; show(); }
  }

  async function refresh() {
    failed = false;
    if (session) {
      try { account.me = await api('rpc/my_account', { method: 'POST', body: '{}' }); account.me.name = session.user.user_metadata?.name || account.me.name || ''; account.me.phone ??= ''; } catch { failed = true; account.me = null; }
    } else account.me = null;
    $('open-account').textContent = session ? 'Account' : 'Sign in';
    onChange(account.me);
    if ($('account').open && view !== 'newpassword') draw();
  }

  function open(next = 'signin', email = '') { view = next; typed = email || typed; closeOther(); show(); if (session) refresh(); }
  function show() { if (!$('account').open) $('account').showModal(); draw(); $('account-title').focus(); }
  function go(next) { view = next; draw(); $('account-title').focus(); }
  const text = (label, action) => el('button', { type: 'button', className: 'text-button', onclick: action }, label);

  // One form builder for signing in, joining and changing a password.
  function form({ name, email, password, button, busy, action }) {
    const field = (id, label, type, auto, hint) => el('div', { className: 'field' }, el('label', { htmlFor: id }, label),
      el('input', { id, type, autocomplete: auto, value: type === 'email' ? typed : type === 'text' ? typedName : '', maxLength: type === 'text' ? 60 : 254, 'aria-describedby': id + '-error', oninput: e => { if (type === 'email') typed = e.target.value; if (type === 'text') typedName = e.target.value; } }),
      hint ? el('p', { className: 'hint' }, hint) : null, el('p', { className: 'error', id: id + '-error' }));
    const problem = el('p', { className: 'error', role: 'alert' }), submit = el('button', { className: 'button', type: 'submit' }, button);
    return el('form', { noValidate: true, onsubmit: async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const wrong = [];
      const check = (id, fine, message) => { $(id + '-error').textContent = fine ? '' : message; $(id).setAttribute('aria-invalid', !fine); if (!fine) wrong.push($(id)); };
      // The greeting in our emails uses this, so it may only hold a name.
      if (name) check('account-name', /^[\p{L}\p{M}][\p{L}\p{M} '’-]{1,59}$/u.test(typedName.trim()), 'Enter your name using letters only.');
      if (email) check('account-email', /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[a-z]{2,}$/i.test(typed.trim()), 'Enter an email address like name@example.com.');
      if (password) { const v = $('account-password').value; check('account-password', password === 'new' ? v.length >= MIN_PASSWORD : v.length > 0, password === 'new' ? `Use at least ${MIN_PASSWORD} characters.` : 'Enter your password.'); }
      if (wrong.length) return wrong[0].focus();
      submit.disabled = true; submit.textContent = busy; problem.textContent = '';
      try {
        const { data, error } = await action(typed.trim().toLowerCase(), password ? $('account-password').value : undefined);
        if (error) throw error;
        return data;
      } catch (error) {
        problem.textContent = ERRORS[error.code] ?? 'That did not work. Check your connection and try again.';
      } finally { submit.disabled = false; submit.textContent = button; }
    } }, name ? field('account-name', 'Full name', 'text', 'name') : null, email ? field('account-email', 'Email address', 'email', 'username') : null,
      password ? field('account-password', password === 'new' ? 'New password' : 'Password', 'password', password === 'new' ? 'new-password' : 'current-password', password === 'new' ? `At least ${MIN_PASSWORD} characters. Do not reuse one from another site.` : null) : null,
      problem, submit);
  }
  const then = (call, next) => async (...args) => { const result = await call(...args); if (!result.error) next(); return result; };

  const VIEWS = {
    signin: ['Sign in', () => [
      form({ email: true, password: 'current', button: 'Sign in', busy: 'Signing in…', action: then((email, password) => client.signInWithPassword({ email, password }), () => say('You are signed in.')) }),
      el('div', { className: 'switch' }, el('p', {}, 'New here? ', text('Create an account', () => go('join'))), el('p', {}, text('I forgot my password', () => go('forgot')))) ]],
    join: ['Create an account', () => [
      el('p', { className: 'lead' }, 'An account lets you see your orders and use your store credit. Use the email address you order with, and credit from earlier orders will be there too.'),
      form({ name: true, email: true, password: 'new', button: 'Create account', busy: 'Creating account…', action: then((email, password) => client.signUp({ email, password, options: { emailRedirectTo: home(), data: { name: typedName.trim(), first_name: typedName.trim().split(/\s+/)[0] } } }), () => go('sent')) }),
      el('p', { className: 'switch' }, 'Already have an account? ', text('Sign in', () => go('signin'))) ]],
    sent: ['Check your email', () => [
      el('p', { className: 'lead' }, `We have sent a link to ${typed.trim()}. Open it to confirm the address is yours, and your account will be ready.`),
      el('p', {}, 'If nothing arrives in a few minutes, check your spam folder. If you already have an account, sign in or reset your password instead.'),
      el('p', { className: 'switch' }, text('Go to sign in', () => go('signin'))) ]],
    forgot: ['Reset your password', () => [
      el('p', { className: 'lead' }, 'Enter your email address and we will send you a link to choose a new password.'),
      form({ email: true, button: 'Send reset link', busy: 'Sending…', action: then(email => client.resetPasswordForEmail(email, { redirectTo: home() }), () => go('resetsent')) }),
      el('p', { className: 'switch' }, text('Back to sign in', () => go('signin'))) ]],
    resetsent: ['Check your email', () => [ el('p', {}, `If ${typed.trim()} has an account, a link to choose a new password is on its way.`), el('p', { className: 'switch' }, text('Back to sign in', () => go('signin'))) ]],
    newpassword: ['Choose a new password', () => [ form({ password: 'new', button: 'Save new password', busy: 'Saving…', action: then((_, password) => client.updateUser({ password }), () => { view = 'signin'; say('Your new password is saved.'); refresh(); }) }) ]],
    expired: ['That link has expired', () => [ el('p', { className: 'lead' }, 'Links work once and for a limited time. Sign in if you have already confirmed your email address, or ask for a new link.'), el('p', {}, text('Sign in', () => go('signin'))), el('p', {}, text('Reset my password', () => go('forgot'))) ]],
  };

  function draw() {
    const signedIn = session && view !== 'newpassword';
    const [title, parts] = signedIn ? ['Your account', page] : VIEWS[view];
    $('account-title').textContent = title;
    $('account-body').replaceChildren(...parts());
  }

  function page() {
    const me = account.me;
    const foot = el('div', { className: 'foot' }, el('span', {}, session.user.email), el('button', { type: 'button', className: 'link', onclick: async () => { await client.signOut({ scope: 'local' }); view = 'signin'; typed = ''; say('You are signed out.'); $('account').close(); } }, 'Sign out'));
    if (!me) return [el('p', {}, failed ? 'Your account did not load. ' : 'Loading your account…', failed ? text('Try again', refresh) : ''), foot];
    const note = o => [
      o.order_status === 'CANCELLED' ? 'Cancelled' : o.payment_status === 'PAYMENT_CONFIRMED' ? 'Paid and approved' : o.order_status === 'RECEIVED' ? 'Waiting for payment to be confirmed' : STATUS[o.order_status],
      o.credit_status === 'USED' || o.credit_status === 'RESERVED' ? `${naira(o.credit_used_ngn)} store credit used` : o.credit_status === 'RETURNED' ? `${naira(o.credit_used_ngn)} store credit returned to you` : null,
      o.bonus_status === 'ACTIVE' ? `Earned ${naira(o.bonus_ngn)} store credit` : o.bonus_status === 'PENDING' ? `${naira(o.bonus_ngn)} store credit pending` : null ].filter(Boolean);
    return [
      el('div', { className: 'credit' }, 'Store credit you can use', el('b', {}, naira(me.credit_ngn)),
        me.pending_credit_ngn > 0 ? `${naira(me.pending_credit_ngn)} more is pending until payment is confirmed.` : me.credit_ngn > 0 ? 'Choose it in your basket when you place an order.' : 'Spend ₦500,000 or more on an order to earn 5% back.'),
      el('h3', {}, 'Your orders'),
      ...(me.orders.length ? me.orders.map(o => el('div', { className: 'past' }, el('div', { className: 'past-top' }, el('span', {}, o.reference), el('span', {}, naira(o.total_ngn))),
        el('p', {}, o.items.map(i => `${i.quantity} × ${i.product}`).join(', ')), ...note(o).map(n => el('p', { className: 'state-now' }, n)), el('p', {}, new Date(o.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })))) : [el('p', {}, 'You have not placed an order yet.')]),
      foot ];
  }

  $('open-account').onclick = () => open(view === 'newpassword' ? 'newpassword' : 'signin');
  $('close-account').onclick = () => $('account').close();
  $('account').onclick = e => { if (e.target === $('account')) $('account').close(); };
  return account;
}
