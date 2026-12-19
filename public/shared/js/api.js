// Shared helpers used by every page
const SITE_NAME = 'DingaSoko';
const COUNTIES = ['Baringo','Bomet','Bungoma','Busia','Elgeyo-Marakwet','Embu','Garissa','Homa Bay','Isiolo','Kajiado','Kakamega','Kericho','Kiambu','Kilifi','Kirinyaga','Kisii','Kisumu','Kitui','Kwale','Laikipia','Lamu','Machakos','Makueni','Mandera','Marsabit','Meru','Migori','Mombasa','Murang\'a','Nairobi','Nakuru','Nandi','Narok','Nyamira','Nyandarua','Nyeri','Samburu','Siaya','Taita-Taveta','Tana River','Tharaka-Nithi','Trans Nzoia','Turkana','Uasin Gishu','Vihiga','Wajir','West Pokot'];
// Vehicle choices. These must match the lists in backend/src/vehicles.ts, which is what the server accepts.
const BODY_TYPES = ['SUV', 'Hatchback', 'Saloon', 'Station wagon', 'Pickup', 'Van', 'Coupe', 'Convertible', 'Minibus'];
const MOTORBIKE_TYPES = ['Standard', 'Scooter', 'Sport', 'Cruiser', 'Off-road', 'Boda boda'];
const EBIKE_TYPES = ['Commuter', 'Scooter', 'Boda boda', 'Cargo', 'Mountain'];
const VEHICLE_CLASSES = [['car', 'Cars'], ['motorbike', 'Motorbikes'], ['electric_bike', 'Electric bikes']];
const CLASS_NOUN = { car: 'car', motorbike: 'motorbike', electric_bike: 'electric bike' };
const TYPES_BY_CLASS = { car: BODY_TYPES, motorbike: MOTORBIKE_TYPES, electric_bike: EBIKE_TYPES };
const ALL_TYPES = [...new Set([...BODY_TYPES, ...MOTORBIKE_TYPES, ...EBIKE_TYPES])];
const FUELS = ['Petrol', 'Diesel', 'Hybrid', 'Electric'];
const TRANSMISSIONS = ['Automatic', 'Manual'];
const CONDITIONS = ['Foreign used', 'Kenyan used', 'New'];
// Shortcuts and suggestions only. Any make can be typed; a quick link just applies the same make filter.
const POPULAR_MAKES = ['Toyota', 'Mazda', 'Nissan', 'Subaru', 'Honda', 'Suzuki', 'Mitsubishi', 'Volkswagen', 'Mercedes-Benz', 'BMW', 'Isuzu', 'Ford'];
const QUICK_BODY_TYPES = ['SUV', 'Hatchback', 'Saloon', 'Pickup', 'Station wagon'];
const BIKE_MAKES = ['Honda', 'Yamaha', 'Bajaj', 'TVS', 'Suzuki', 'Haojue', 'KTM', 'Royal Enfield', 'Spiro', 'Roam', 'Yadea', 'NIU'];
const QUICK_MAKES = { car: POPULAR_MAKES, motorbike: BIKE_MAKES.slice(0, 8), electric_bike: ['Spiro', 'Roam', 'Yadea', 'NIU', 'Ecobike'] };
const QUICK_TYPES = { car: QUICK_BODY_TYPES, motorbike: ['Boda boda', 'Scooter', 'Sport', 'Off-road', 'Cruiser'], electric_bike: ['Scooter', 'Boda boda', 'Commuter', 'Cargo'] };
const MAKES_BY_CLASS = { car: POPULAR_MAKES, motorbike: BIKE_MAKES.slice(0, 9), electric_bike: ['Spiro', 'Roam', 'Yadea', 'NIU', 'Ecobike', 'Xiaomi'] };
// Full suggestion lists for the Make box (sorted). Sellers can still type any make that is not listed.
const sortMakes = (a) => [...new Set(a)].sort((x, y) => x.localeCompare(y));
const ALL_CAR_MAKES = sortMakes(['Toyota', 'Nissan', 'Mazda', 'Subaru', 'Honda', 'Mitsubishi', 'Suzuki', 'Isuzu', 'Daihatsu', 'Lexus', 'Hino', 'Fuso', 'UD Trucks', 'Datsun', 'Mercedes-Benz', 'BMW', 'Audi', 'Volkswagen', 'Volvo', 'Peugeot', 'Renault', 'Citroen', 'Opel', 'Fiat', 'Skoda', 'Mini', 'Porsche', 'Land Rover', 'Range Rover', 'Jaguar', 'Bentley', 'Rolls-Royce', 'Aston Martin', 'Maserati', 'Ferrari', 'Lamborghini', 'Ford', 'Chevrolet', 'Jeep', 'Dodge', 'Chrysler', 'Cadillac', 'GMC', 'Tesla', 'Hyundai', 'Kia', 'SsangYong', 'Chery', 'Geely', 'BYD', 'Great Wall', 'Haval', 'JAC', 'Foton', 'Tata', 'Mahindra', 'Proton', 'Perodua', 'Dongfeng', 'FAW', 'MG', 'GAC', 'Changan', 'Zotye', 'Maruti Suzuki', 'Scania', 'MAN', 'Iveco', 'DAF', 'Tata Daewoo', 'Other']);
const ALL_BIKE_MAKES = sortMakes(['Honda', 'Yamaha', 'Suzuki', 'Kawasaki', 'Bajaj', 'TVS', 'Hero', 'Haojue', 'Boxer', 'Skygo', 'Sanlg', 'Lifan', 'Loncin', 'Zongshen', 'Qlink', 'Kymco', 'SYM', 'Piaggio', 'Vespa', 'Aprilia', 'Ducati', 'Triumph', 'Harley-Davidson', 'BMW Motorrad', 'KTM', 'Husqvarna', 'Royal Enfield', 'Benelli', 'CFMoto', 'Jincheng', 'Dayun', 'Senke', 'Fekon', 'Hartford', 'Mahindra', 'Jawa', 'Kenbo', 'Ranger', 'Yamasaki', 'Other']);
const ALL_EBIKE_MAKES = sortMakes(['Spiro', 'Roam', 'Yadea', 'NIU', 'Ecobike', 'Xiaomi', 'Ampersand', 'ARC Ride', 'Zeno', 'Kiri EV', 'Tailg', 'Aima', 'Segway', 'Ola Electric', 'Ather', 'Bajaj Chetak', 'TVS iQube', 'Super Soco', 'Gogoro', 'Okinawa', 'Hero Electric', 'Other']);
const MAKE_SUGGESTIONS = { car: ALL_CAR_MAKES, motorbike: ALL_BIKE_MAKES, electric_bike: ALL_EBIKE_MAKES };
const LEGACY_LAND_USES = ['Crops','Dairy / livestock','Mixed farming','Tea or coffee','Horticulture','Bare land','Residential plots'];

const App = { user: null };

async function api(method, url, body) {
  const opts = { method, credentials: 'same-origin', headers: { 'X-Requested-With': 'shamba' } };
  if (body instanceof FormData) opts.body = body;
  else if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try { res = await fetch('/api' + url, opts); }
  catch {
    // fetch rejects for any request that never got an HTTP response. Only claim "offline" when the browser says so.
    throw Object.assign(new Error(navigator.onLine === false
      ? 'No internet connection. Please check your data or Wi-Fi and try again.'
      : 'We could not reach DingaSoko just now. Please try again in a moment.'), { network: true });
  }
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status });
  return data;
}

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => 'KES ' + Number(n || 0).toLocaleString('en-KE');
const fmtDate = (d) => d ? new Date(d.replace(' ', 'T') + 'Z').toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const fmtDateTime = (d) => d ? new Date(d.replace(' ', 'T') + 'Z').toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
const phoneShow = (p) => p && p.startsWith('254') ? '0' + p.slice(3) : p || '';
function contactLinks(phone, email, subject = '', extra = {}) {
  const links = [];
  if (phone) links.push(`<a class="btn sm" href="tel:+${esc(phone.replace(/^\+/, ''))}">Call: ${esc(phoneShow(phone))}</a>`);
  if (extra.whatsapp) links.push(`<a class="btn outline sm" href="https://wa.me/${esc(extra.whatsapp.replace(/\D/g, ''))}${extra.text ? '?text=' + esc(encodeURIComponent(extra.text)) : ''}" target="_blank" rel="noopener">WhatsApp: ${esc(phoneShow(extra.whatsapp))}</a>`);
  if (email) links.push(`<a class="btn outline sm" href="mailto:${esc(email)}${subject ? '?subject=' + esc(encodeURIComponent(subject)) : ''}">Email: ${esc(email)}</a>`);
  const other = extra.other ? `<p class="small contact-other"><b>Also reach the seller on:</b> ${esc(extra.other)}</p>` : '';
  return links.length || other ? `<div class="actions contact-links">${links.join('')}</div>${other}` : '';
}
const options = (list, placeholder) => (placeholder ? `<option value="">${placeholder}</option>` : '') + list.map((x) => `<option>${esc(x)}</option>`).join('');

const STATE = {
  unpaid: ['Not paid yet', 'amber'], pending: ['Waiting for review', 'amber'], live: ['Live', 'green'],
  expired: ['Expired', 'grey'], rejected: ['Rejected', 'red'], sold: ['Sold', 'grey'],
  accepted: ['Accepted', 'green'], declined: ['Declined', 'red'], new: ['New', 'amber'], done: ['Done', 'grey'],
  open: ['Open', 'amber'], answered: ['Answered', 'green'], closed: ['Closed', 'grey'], success: ['Paid', 'green'], failed: ['Failed', 'red'],
  active: ['Active', 'green'], suspended: ['Suspended', 'red'], banned: ['Banned', 'red'],
};
const tag = (s) => { const [t, c] = STATE[s] || [s, '']; return `<span class="tag ${c}">${esc(t)}</span>`; };

function toast(msg, bad) {
  const t = document.createElement('div');
  t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg; t.setAttribute('role', 'status');
  document.body.appendChild(t); setTimeout(() => t.remove(), 4200);
}

// Small local SVGs keep the interface crisp without loading an icon library.
function icon(name) {
  const paths = {
    search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    shield: '<path d="m12 3 8 3v6c0 4-5 7-8 9-3-2-8-5-8-9V6l8-3Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
    message: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2V11.5A8.5 8.5 0 0 1 10.5 3h2a8.5 8.5 0 0 1 8.5 8.5Z"/><path d="M7 9h9M7 13h6"/>',
    leaf: '<path d="M20 3c-8 0-16 2-16 9a7 7 0 0 0 7 7c7 0 9-8 9-16Z"/><path d="M3 22 15 10"/>',
    arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    landscape: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="16" cy="8" r="1.5"/><path d="m3 17 6-7 5 6 3-3 4 4"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    sliders: '<path d="M4 7h8m4 0h4M4 17h3m4 0h9"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    wallet: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 8V5l13-3v3m5 7h-6v4h6"/>',
    size: '<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    bike: '<circle cx="6" cy="16" r="3"/><circle cx="18" cy="16" r="3"/><path d="M6 16l3-6h5l4 6M9 10L8 7H6M13.5 10l1-3H17"/>',
    car: '<path d="M5 16V12.5l1.6-4.3A2 2 0 0 1 8.5 7h7a2 2 0 0 1 1.9 1.2l1.6 4.3V16"/><path d="M3.5 16h17v2.5a.5.5 0 0 1-.5.5h-2a.5.5 0 0 1-.5-.5V17.5h-11v1a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5z"/><circle cx="7.8" cy="13" r=".9"/><circle cx="16.2" cy="13" r=".9"/>',
    gauge: '<path d="M4.5 17a8 8 0 1 1 15 0"/><path d="m12 13 3.5-4"/><circle cx="12" cy="13.5" r="1.2"/>',
    fuel: '<path d="M5 20V5a1.5 1.5 0 0 1 1.5-1.5h6A1.5 1.5 0 0 1 14 5v15"/><path d="M4 20h11M14 9h2.5A1.5 1.5 0 0 1 18 10.5V16a1.5 1.5 0 0 0 3 0V8l-2.5-2.5"/><path d="M7 7.5h4"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3m0 12v3M3 12h3m12 0h3m-15.4-6.4 2.1 2.1m9.6 9.6 2.1 2.1m0-13.8-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
    heart: '<path d="M12 20.5s-7.5-4.6-9.2-9.3C1.6 7.9 3.6 4.5 7 4.5c2 0 3.5 1 5 2.8 1.5-1.8 3-2.8 5-2.8 3.4 0 5.4 3.4 4.2 6.7-1.7 4.7-9.2 9.3-9.2 9.3Z"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
    left: '<path d="m15 6-6 6 6 6"/>',
  };
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.leaf}</svg>`;
}
function loadingHTML(label = 'Loading…') {
  return `<div class="loading-state" role="status">${esc(label)}</div>`;
}
function emptyHTML(title, message, action = '') {
  return `<div class="empty-state">${icon('car')}<h3>${esc(title)}</h3><p>${esc(message)}</p>${action}</div>`;
}
function modal(html) {
  const previousFocus = document.activeElement;
  const o = document.createElement('div');
  o.className = 'overlay';
  o.innerHTML = `<div class="modal" role="dialog" aria-modal="true" tabindex="-1"><button class="modal-close" type="button" aria-label="Close dialog">×</button>${html}</div>`;
  const dialog = $('.modal', o);
  const syncDialog = () => {
    dialog.setAttribute('aria-label', $('h2, h3', dialog)?.textContent || 'DingaSoko dialog');
    if (!$('.modal-close', dialog)) dialog.insertAdjacentHTML('afterbegin', '<button class="modal-close" type="button" aria-label="Close dialog">×</button>');
    $('.modal-close', dialog).onclick = () => o.remove();
    if (o.isConnected && !dialog.contains(document.activeElement)) dialog.focus();
  };
  const observer = new MutationObserver(syncDialog);
  observer.observe(dialog, { childList: true, subtree: true });
  syncDialog();
  const previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  const remove = o.remove.bind(o);
  o.remove = () => { observer.disconnect(); remove(); document.body.style.overflow = previousOverflow; if (previousFocus?.isConnected) previousFocus.focus(); };
  $('.modal-close', o).onclick = () => o.remove();
  o.addEventListener('click', (e) => { if (e.target === o) o.remove(); });
  o.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); o.remove(); }
    if (e.key !== 'Tab') return;
    const focusable = $$('a[href], button, input, select, textarea, [tabindex="0"]', dialog).filter((el) => !el.disabled && el.getClientRects().length);
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!first) { e.preventDefault(); dialog.focus(); return; }
    if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  document.body.appendChild(o);
  ( $('input:not([type="hidden"]), select, textarea', dialog) || dialog ).focus();
  return o;
}
// Year, make and model when the listing has them; otherwise the title the seller wrote.
const carName = (l) => [l.year, l.make, l.model].filter(Boolean).join(' ') || l.title || 'Vehicle for sale';
// Sample listings may show a licensed photo dropped into assets/samples/ (see assets/samples/README.md). If the file is missing, the placeholder stays.
const sampleImage = (l) => `assets/samples/${[l.vehicle_class || 'car', l.make, l.model].join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.jpg`;
// Stock photos for samples when no file is in assets/samples/: a fixed picture per listing, chosen from the id so it never changes between visits.
const SAMPLE_PHOTO_SETS = { car: ['car', 101], motorbike: ['motorcycle,bicycle', 201], electric_bike: ['ebike,electric-bike', 301] };
const samplePhotoUrl = (l) => { const [tag, base] = SAMPLE_PHOTO_SETS[l.vehicle_class || 'car'] || SAMPLE_PHOTO_SETS.car; return `https://loremflickr.com/1000/667/${tag}?lock=${base + (Number(l.id) || 0) % 50}`; };
document.addEventListener('error', (e) => {
  const el = e.target; if (!el || !el.classList || !el.classList.contains('sample-img')) return;
  if (el.dataset.fallback) { const next = el.dataset.fallback; el.dataset.fallback = ''; el.src = next; } else el.remove();
}, true);
const classIcon = (l) => (l && l.vehicle_class && l.vehicle_class !== 'car' ? 'bike' : 'car');
const noun = (l) => CLASS_NOUN[(l && l.vehicle_class) || 'car'] || 'car';
const kmText = (n) => `${Number(n).toLocaleString('en-KE')} km`;
const placeText = (l) => [l.subcounty, l.county].filter(Boolean).join(', ');
// A listing card. Only facts the listing really has are shown; nothing is filled in. The first few images load at once, the rest lazily.
// A card shows up to five photos as a slideshow; with reduced motion or Data Saver it shows the first only.
const SLIDES_ON = !matchMedia('(prefers-reduced-motion: reduce)').matches && !(navigator.connection && navigator.connection.saveData);
function slides(l, name, eager) {
  const list = SLIDES_ON && Array.isArray(l.photos) && l.photos.length > 1 ? l.photos.slice(0, 5) : [l.cover];
  const img = (f, k) => `<img class="${k === 0 ? 'on' : ''}" src="/uploads/${esc(f)}" alt="${k === 0 ? esc(name) : ''}" width="800" height="600" sizes="(min-width: 1100px) 25vw, (min-width: 700px) 33vw, 100vw" ${k === 0 && eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;
  const dots = list.length > 1 ? `<span class="slide-dots" aria-hidden="true">${list.map((_, k) => `<i${k === 0 ? ' class="on"' : ''}></i>`).join('')}</span>` : '';
  return list.map(img).join('') + dots;
}
(function slideshow() {
  if (!SLIDES_ON || !('IntersectionObserver' in window)) return;
  const seen = new Set(), io = new IntersectionObserver((es) => es.forEach((e) => (e.isIntersecting ? seen.add(e.target) : seen.delete(e.target))));
  const watch = () => document.querySelectorAll('.car-card .pic:not([data-ss])').forEach((p) => { if (p.querySelectorAll('img').length > 1) { p.dataset.ss = '1'; io.observe(p); } });
  new MutationObserver(watch).observe(document.documentElement, { childList: true, subtree: true }); watch();
  setInterval(() => {
    if (document.hidden) return;
    seen.forEach((p) => {
      if (!p.isConnected) { seen.delete(p); return; }
      const imgs = [...p.querySelectorAll('img')], dots = [...p.querySelectorAll('.slide-dots i')];
      if (imgs.length < 2) return;
      const at = Math.max(0, imgs.findIndex((x) => x.classList.contains('on'))), nx = (at + 1) % imgs.length;
      imgs[at].classList.remove('on'); imgs[nx].classList.add('on');
      dots.forEach((d, k) => d.classList.toggle('on', k === nx));
    });
  }, 3200);
})();

function cardHTML(l, i = 99) {
  const name = carName(l), eager = i < 3;
  const facts = [
    l.mileage_km != null && l.mileage_km !== '' ? ['gauge', kmText(l.mileage_km)] : null,
    l.fuel ? ['fuel', l.fuel] : null,
    l.battery_range_km ? ['fuel', `${l.battery_range_km} km range`] : null,
    l.transmission && !l.battery_range_km ? ['gear', l.transmission] : null,
    placeText(l) ? ['pin', placeText(l)] : null,
  ].filter(Boolean);
  const cover = !l.cover && l.is_sample ? `<img class="sample-img" src="${esc(sampleImage(l))}" data-fallback="${esc(samplePhotoUrl(l))}" referrerpolicy="no-referrer" alt="${esc(name)} (sample)" width="800" height="600" loading="lazy" decoding="async">` : l.cover ? slides(l, name, eager) : '';
  return `<a class="card car-card" href="listing.html?id=${encodeURIComponent(l.id)}"><div class="pic"><span class="photo-placeholder" aria-hidden="true">${icon(classIcon(l))}No photo yet</span>${cover}${l.is_sample ? '<span class="tag pic-tag sample">Sample listing</span>' : l.vehicle_condition ? `<span class="tag pic-tag">${esc(l.vehicle_condition)}</span>` : ''}</div><div class="body">
    <h3>${esc(name)}</h3>
    <div class="price-row"><span class="price">${money(l.price)}</span>${l.negotiable ? '<span class="tag">Negotiable</span>' : ''}</div>
    ${facts.length ? `<ul class="facts-row">${facts.map(([ico, text]) => `<li>${icon(ico)}<span>${esc(text)}</span></li>`).join('')}</ul>` : ''}
    <span class="card-cta">View details ${icon('arrow')}</span>
  </div></a>`;
}
// Failed media should leave a meaningful placeholder, rather than a broken image.
document.addEventListener('error', (event) => {
  if (event.target.matches?.('.card .pic img') && !event.target.classList.contains('sample-img')) event.target.remove();
}, true);

// Disable a button while a request runs, so people do not tap twice
async function busy(btn, fn) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = 'Please wait...';
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
}

// Capabilities come from the server (user.capabilities). They describe what the account may do;
// the server re-checks every request. The chosen workspace below is only a display preference.
const KINDS = ['seller', 'surveyor'];
const intentFrom = (search = location.search) => {
  const r = new URLSearchParams(search).get('role') || new URLSearchParams(search).get('kind');
  return KINDS.includes(r) ? r : null;
};
const capOf = (u, kind) => (u && u.capabilities && u.capabilities[kind]) || { status: 'none', level: 'none', canOperate: false, canManage: false };
const isApproved = (u, kind) => capOf(u, kind).level === 'approved';
const hasWorkspace = (u, kind) => capOf(u, kind).canManage || capOf(u, kind).canOperate;
const WORKSPACE_KEY = 'ss_workspace';
function getWorkspace(u) {
  let w = 'member';
  try { w = localStorage.getItem(WORKSPACE_KEY) || 'member'; } catch { /* storage unavailable */ }
  return KINDS.includes(w) && hasWorkspace(u, w) ? w : 'member';
}
function setWorkspace(w) { try { localStorage.setItem(WORKSPACE_KEY, w); } catch { /* storage unavailable */ } }
const applyHref = (kind) => `apply.html?kind=${kind}`;
// Where "Sell Your Vehicle" / "Become a seller" should lead for this person.
function sellerEntry(u) {
  if (!u) return 'register.html?role=seller';
  return capOf(u, 'seller').canOperate ? 'add-listing.html' : applyHref('seller');
}

// Upload with progress and cancel. fetch() cannot report upload progress.
function upload(url, formData, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api' + url);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Requested-With', 'shamba');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* empty body */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(Object.assign(new Error(data.error || 'Upload failed. Please try again.'), { status: xhr.status, fields: data.fields }));
    };
    xhr.onerror = () => reject(Object.assign(new Error('The upload was interrupted. Check your connection and try again.'), { network: true }));
    xhr.onabort = () => reject(Object.assign(new Error('Upload cancelled.'), { cancelled: true }));
    if (signal) signal.addEventListener('abort', () => xhr.abort());
    xhr.send(formData);
  });
}

// Require login (and optionally a role or capability). Sends people to the right place if not allowed.
// roles: ['admin'] checks the account role; 'seller:operate' style entries check server-reported capabilities.
async function guard(roles) {
  const u = await App.ready;
  if (!u) { location.href = 'login.html?next=' + encodeURIComponent(location.pathname.split('/').pop() + location.search); return null; }
  if (!roles) return u;
  const ok = roles.some((r) => {
    const [k, level] = r.split(':');
    if (KINDS.includes(k)) return level === 'manage' ? capOf(u, k).canManage : capOf(u, k).canOperate;
    return u.role === r;
  });
  if (!ok) {
    const need = roles.map((r) => r.split(':')[0]).find((k) => KINDS.includes(k));
    location.href = u.role === 'admin' ? 'admin.html' : need ? applyHref(need) : 'dashboard.html';
    return null;
  }
  return u;
}
