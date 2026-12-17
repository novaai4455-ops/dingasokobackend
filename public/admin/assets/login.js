// Administrator sign-in on the Render host. The session cookie is issued by this host, so it works for /admin and /api here.
const form = $('#admin-login'), err = $('#err');
// The workspace may be hosted under a private path (ADMIN_PATH); this page is always at <base>/login.
const ADMIN_BASE = location.pathname.replace(/\/login\/?$/, '') || '/admin';
const next = (() => { const n = new URLSearchParams(location.search).get('next') || ''; return (n === ADMIN_BASE || (n.startsWith(ADMIN_BASE + '/') && /^[\w./-]+$/.test(n))) && !n.includes('..') ? n : ADMIN_BASE; })();
form.addEventListener('submit', async (e) => {
  e.preventDefault(); err.textContent = '';
  try {
    const d = await busy($('#go'), () => api('POST', '/auth/login', { email: form.elements.email.value, password: form.elements.password.value }));
    if (d.user.role !== 'admin') {
      await api('POST', '/auth/logout').catch(() => {}); // do not leave an ordinary session on the admin host
      err.textContent = 'This account is not an administrator. Sign in to the marketplace instead.';
      return;
    }
    location.href = next;
  } catch (x) { err.textContent = x.message; }
});
