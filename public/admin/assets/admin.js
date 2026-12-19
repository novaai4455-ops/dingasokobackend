// The workspace may be hosted under a private path (ADMIN_PATH); everything here is relative to wherever this page was opened.
const ADMIN_BASE = location.pathname.replace(/\/+$/, '') || '/admin';
const side = $('#side'), panel = $('#panel');
const SECTIONS = [['overview', 'Overview'], ['verification', 'Verification'], ['listings', 'Listings'], ['support', 'Support inbox'], ['users', 'Users'], ['surveyors', 'Brokers'], ['mechanics', 'Mechanics'], ['payments', 'Payments'], ['fees', 'Fees']];
let stats = {}, current = 'overview';
let pending = false;
const sectionIcons = { verification: 'shield', overview: 'grid', listings: 'landscape', support: 'message', users: 'user', surveyors: 'pin', mechanics: 'pin', payments: 'wallet', fees: 'wallet' };
const sectionNotes = { verification: 'Check seller and broker identity applications. Documents open only for reviewers, and every view and decision is recorded.', overview: 'A clear view of your marketplace. Start with what needs your attention.', listings: 'Review car details, logbooks and seller IDs, and keep the marketplace up to date.', support: 'Help people move forward. Read, reply, and resolve conversations.', users: 'Manage buyer, seller, and broker accounts.', surveyors: 'Review broker profiles and verification.', mechanics: 'Mechanics list themselves with no checks. Hide any profile that looks wrong.', payments: 'Track listing fees and broker subscriptions.', fees: 'Set what sellers pay to list a car and what brokers pay to subscribe.' };
const heading = (key) => `<div class="admin-heading"><span class="eyebrow">DingaSoko / Administration</span><h1>${SECTIONS.find(([k]) => k === key)[1]}</h1><p>${sectionNotes[key]}</p></div>`;

const table = (head, rows) => `<div class="table-tools"><label for="table-search">Search this table</label><input type="search" id="table-search" placeholder="Type to filter these records"><span id="table-count" role="status">${rows.length} records</span></div><p class="table-scroll-hint" hidden>Scroll across the table to see all columns →</p><div class="tablewrap" tabindex="0" role="region" aria-label="${SECTIONS.find(([k]) => k === current)[1]} records"><table class="list"><thead><tr>${head.map((h) => `<th scope="col">${h || '<span class="sr-only">Actions</span>'}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${head.length}" class="table-empty">No records in this section yet.</td></tr>`}</tbody></table></div><p class="notice hidden" id="table-no-results">No records match your search. Try a different name or reference.</p>`;
function wireTableSearch() {
  const search = $('#table-search');
  if (!search) return;
  search.oninput = () => {
    const rows = $$('table.list tbody tr').filter((row) => !row.querySelector('.table-empty'));
    const query = search.value.trim().toLocaleLowerCase();
    rows.forEach((row) => row.hidden = !row.textContent.toLocaleLowerCase().includes(query));
    const count = rows.filter((row) => !row.hidden).length;
    $('#table-count').textContent = `${count} of ${rows.length} records`;
    $('#table-no-results').classList.toggle('hidden', !query || count > 0);
  };
}

function drawSide() {
  const badge = { listings: stats.pendingListings, support: stats.openTickets, surveyors: stats.surveyorsToVerify, verification: stats.pendingApplications?.total };
  side.innerHTML = `<div class="side-heading"><span class="eyebrow">Your workspace</span><strong>Marketplace<br>management.</strong></div>` + SECTIONS.map(([k, t]) => `<button data-k="${k}" class="${k === current ? 'on' : ''}" ${k === current ? 'aria-current="page"' : ''} ${pending ? 'disabled' : ''}><span class="side-label">${icon(sectionIcons[k])}${t}</span>${badge[k] ? `<span class="count">${badge[k]}</span>` : ''}</button>`).join('') + `<a class="side-back" href="index.html">${icon('arrow')} View marketplace</a>`;
}
async function open(k) {
  if (pending || !SECTIONS.some(([key]) => key === k)) return;
  const restoreFocus = side.contains(document.activeElement) || panel.contains(document.activeElement);
  pending = true;
  current = k;
  panel.onclick = null;
  drawSide();
  panel.setAttribute('aria-busy', 'true');
  panel.innerHTML = heading(k) + loadingHTML('Loading your workspace…');
  try {
    stats = await api('GET', '/admin/stats');
    await views[k]();
    wireTableSearch();
    const tabs = $('.tabs', panel), selected = $('.tabs .on', panel);
    if (tabs && selected) tabs.scrollLeft = selected.offsetLeft - tabs.offsetLeft - 8;
    const tableContainer = $('.tablewrap', panel), scrollHint = $('.table-scroll-hint', panel);
    if (tableContainer && scrollHint) {
      new ResizeObserver((_, observer) => {
        if (!tableContainer.isConnected) { observer.disconnect(); return; }
        scrollHint.hidden = tableContainer.scrollWidth <= tableContainer.clientWidth + 1;
      }).observe(tableContainer);
    }
  } catch (e) {
    panel.innerHTML = heading(k) + emptyHTML('This section couldn’t load.', e.message, '<button class="btn outline" id="retry-admin">Try again</button>');
    $('#retry-admin').onclick = () => open(k);
  } finally {
    pending = false;
    panel.setAttribute('aria-busy', 'false');
    drawSide();
    if (restoreFocus) { const title = $('h1', panel); title.tabIndex = -1; title.focus({ preventScroll: true }); }
  }
}
side.onclick = (e) => { const b = e.target.closest('button'); if (b) open(b.dataset.k); };

const views = {
  async overview() {
    const s = stats, st = (n, label, alert) => `<div class="stat ${alert && n ? 'alert' : ''}"><b>${n}</b><span>${label}</span></div>`;
    panel.innerHTML = heading('overview') + `<div class="admin-section-title"><h2>Needs your attention</h2><span>Review queues</span></div><div class="review-queues">${[['verification', s.pendingApplications?.total, 'Applications to review', 'Check seller and broker identity before access is granted.'], ['listings', s.pendingListings, 'Listings to review', 'Review car details, logbooks and seller IDs.'], ['support', s.openTickets, 'Open conversations', 'Answer questions and help resolve issues.'], ['surveyors', s.surveyorsToVerify, 'Brokers to verify', 'Check broker details before profiles go live.']].map(([key, count, label, note]) => `<button class="queue-card" data-open="${key}"><span class="queue-icon">${icon(sectionIcons[key])}</span><b>${count ?? 0}</b><strong>${label}</strong><span>${note}</span><span class="queue-link">Open ${SECTIONS.find(([k]) => k === key)[1].toLowerCase()} ${icon('arrow')}</span></button>`).join('')}</div><div class="admin-section-title"><h2>Marketplace at a glance</h2><span>Current totals</span></div><div class="stats">
      ${st(s.liveListings, 'Live listings')}${st(s.sellers, 'Sellers')}${st(s.buyers, 'Buyers')}
      ${st(money(s.revenueMonth), 'Income this month')}${st(money(s.revenueTotal), 'Income in total')}</div>
      <div class="admin-note">${icon('shield')}<p><strong>A well-kept marketplace starts here.</strong> Review listings within 1–2 days and aim to answer support messages the same day.</p></div>`;
    $$('[data-open]', panel).forEach((button) => button.onclick = () => open(button.dataset.open));
  },

  async verification() {
    const f = views._vf ?? { kind: '', status: '' };
    const q = new URLSearchParams(); if (f.kind) q.set('kind', f.kind); if (f.status) q.set('status', f.status);
    const d = await api('GET', '/admin/applications' + (q.toString() ? '?' + q : ''));
    const opt = (v, l, cur) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`;
    panel.innerHTML = heading('verification') + `<form class="queue-filters" id="vq-filters"><div><label for="vq-kind">Type</label><select id="vq-kind">${opt('', 'Sellers and brokers', f.kind)}${opt('seller', 'Sellers', f.kind)}${opt('surveyor', 'Brokers', f.kind)}</select></div>
      <div><label for="vq-status">Status</label><select id="vq-status">${opt('', 'Waiting for review', f.status)}${opt('changes_requested', 'Changes requested', f.status)}${opt('approved', 'Approved', f.status)}${opt('rejected', 'Rejected', f.status)}${opt('suspended', 'Suspended', f.status)}${opt('revoked', 'Revoked', f.status)}${opt('all', 'All', f.status)}</select></div></form>
      <div class="two wide"><div>${d.applications.length ? `<ul class="queue-list" aria-label="Applications">${d.applications.map((a) => `<li><button type="button" class="queue-item" data-kind="${a.kind}" data-id="${a.id}"><span><b>${esc(a.legal_name || a.name)}</b><br><span class="muted small">${esc(a.kind)} · ${esc(a.email || '')}${a.license_no ? ' · Licence ' + esc(a.license_no) : ''}</span></span><span class="queue-meta">${tag(a.status)}<span class="muted small">${a.submitted_at ? fmtDate(a.submitted_at) : 'Not submitted'} · ${a.documents} doc${a.documents === 1 ? '' : 's'}</span></span></button></li>`).join('')}</ul>` : emptyHTML('Nothing to review.', 'No applications match this filter.')}</div>
      <div id="application" aria-live="polite"><p class="muted">Select an application to see the details.</p></div></div>`;
    $('#vq-kind').onchange = (e) => { views._vf = { ...f, kind: e.target.value }; open('verification'); };
    $('#vq-status').onchange = (e) => { views._vf = { ...f, status: e.target.value }; open('verification'); };
    $$('.queue-item', panel).forEach((b) => (b.onclick = () => { $$('.queue-item', panel).forEach((x) => x.classList.remove('sel')); b.classList.add('sel'); loadRecord('application', (id) => applicationDetail(b.dataset.kind, id), b.dataset.id); }));
  },

  async listings() {
    const filter = views._lf ?? 'pending';
    const samples = filter === 'samples';
    const d = await api('GET', '/admin/listings?' + (samples ? 'sample=1' : 'sample=0&status=' + filter));
    const toolbar = samples ? `<div class="actions" style="margin:12px 0"><button class="btn sm" id="add-samples" type="button"${d.listings.length ? ' disabled' : ''}>Add sample listings</button><button class="btn outline sm" id="photo-samples" type="button"${d.listings.length ? '' : ' disabled'}>Add photos to samples</button><button class="btn danger sm" id="remove-samples" type="button"${d.listings.length ? '' : ' disabled'}>Remove all samples</button><span class="muted small">Samples are placeholders with no contact details. They are labelled "Sample listing" for visitors. Real listings are never touched.</span></div>` : '';
    panel.innerHTML = heading('listings') + `<div class="tabs">${['pending', 'live', 'unpaid', 'rejected', 'sold', '', 'samples'].map((s) => `<button data-s="${s}" class="${s === filter ? 'on' : ''}" aria-pressed="${s === filter}">${s || 'All'}</button>`).join('')}</div>${toolbar}
      <div class="two wide"><div>${table(['Vehicle', 'Seller', 'Price', 'Status'], d.listings.map((l) => `<tr class="pick" data-id="${l.id}"><td><button class="record-link" type="button">${esc(isCar(l) ? carName(l) : l.title)}</button>${isCar(l) ? '' : ' <span class="tag">Older land listing</span>'}${l.is_sample ? ' <span class="tag amber">Sample</span>' : ''}<br><span class="muted small">${esc(l.county)} · ${isCar(l) ? (l.mileage_km != null ? Number(l.mileage_km).toLocaleString('en-KE') + ' km' : '') : l.size_acres + ' acres'}</span></td><td>${esc(l.seller)}</td><td>${money(l.price)}</td><td>${tag(l.status)}</td></tr>`))}</div><div id="review" class="box"><p class="muted">Select a listing to review its details and documents.</p></div></div>`;
    $('.tabs', panel).onclick = (e) => { if (e.target.dataset.s !== undefined) { views._lf = e.target.dataset.s; open('listings'); } };
    const addPhotos = async (button) => {
      let added = 0, failed = 0;
      for (let round = 0; round < 12; round++) {
        button.textContent = `Adding photos… ${added}`;
        const r = await api('POST', '/admin/samples/photos'); added += r.added; failed += r.failed;
        if (!r.remaining || !r.added) break;
      }
      return { added, failed };
    };
    if ($('#add-samples')) $('#add-samples').onclick = async (e) => { const b = e.target; b.disabled = true; try { const r = await api('POST', '/admin/samples'); toast(`${r.added} sample listings added. Adding photos…`); const p = await addPhotos(b); toast(`${p.added} photos added${p.failed ? `, ${p.failed} could not be fetched. Use "Add photos to samples" to retry` : ''}`); } catch (x) { toast(x.message); } open('listings'); };
    if ($('#photo-samples')) $('#photo-samples').onclick = async (e) => { const b = e.target; b.disabled = true; try { const p = await addPhotos(b); toast(p.added || p.failed ? `${p.added} photos added${p.failed ? `, ${p.failed} could not be fetched` : ''}` : 'Every sample already has a photo'); } catch (x) { toast(x.message); } open('listings'); };
    if ($('#remove-samples')) $('#remove-samples').onclick = async () => { if (!confirm('Remove all sample listings? Real listings are not affected.')) return; try { const r = await api('POST', '/admin/samples/remove'); toast(`${r.removed} sample listings removed`); } catch (x) { toast(x.message); } open('listings'); };
    $$('tr.pick', panel).forEach((tr) => (tr.onclick = () => { if ($('#review, #ticket', panel)?.getAttribute('aria-busy') === 'true') return; $$('tr.pick', panel).forEach((x) => x.classList.remove('sel')); tr.classList.add('sel'); loadRecord('review', review, tr.dataset.id); }));
  },

  async support() {
    const filter = views._tf || '';
    const d = await api('GET', '/admin/tickets' + (filter ? '?status=' + filter : ''));
    panel.innerHTML = heading('support') + `<div class="tabs">${['', 'open', 'answered', 'closed'].map((s) => `<button data-s="${s}" class="${s === filter ? 'on' : ''}" aria-pressed="${s === filter}">${s || 'All'}</button>`).join('')}</div>
      <div class="two"><div>${table(['From', 'Subject', 'Status'], d.tickets.map((t) => `<tr class="pick" data-id="${t.id}"><td><b>${esc(t.name)}</b><br><span class="muted small">${esc(t.email || phoneShow(t.phone))}${t.registered ? '' : ' · guest'}</span></td><td><button class="record-link" type="button">${esc(t.subject)}</button><br><span class="muted small">${fmtDateTime(t.updated_at)}</span></td><td>${tag(t.status)}</td></tr>`))}</div><div id="ticket" class="box"><p class="muted">Select a conversation to read and reply.</p></div></div>`;
    $('.tabs', panel).onclick = (e) => { if (e.target.dataset.s !== undefined) { views._tf = e.target.dataset.s; open('support'); } };
    $$('tr.pick', panel).forEach((tr) => (tr.onclick = () => { if ($('#review, #ticket', panel)?.getAttribute('aria-busy') === 'true') return; $$('tr.pick', panel).forEach((x) => x.classList.remove('sel')); tr.classList.add('sel'); loadRecord('ticket', ticket, tr.dataset.id); }));
  },

  async users() {
    const d = await api('GET', '/admin/users');
    panel.innerHTML = heading('users') + table(['Name', 'Email', 'Phone', 'Type', 'Joined', 'Status', ''], d.users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email || '')}</td><td>${esc(phoneShow(u.phone))}</td><td>${esc(u.role)}${u.seller_status ? `<br><span class="muted small">Seller: ${esc(u.seller_status)}</span>` : ''}${u.surveyor_status ? `<br><span class="muted small">Broker: ${esc(u.surveyor_status)}</span>` : ''}</td><td>${fmtDate(u.created_at)}</td><td>${tag(u.status)}</td>
      <td>${u.status === 'active' ? `<button class="btn sm danger" data-id="${u.id}" data-to="suspended">Suspend</button> <button class="btn sm danger" data-id="${u.id}" data-to="banned">Ban</button>` : `<button class="btn sm" data-id="${u.id}" data-to="active">${u.status === 'banned' ? 'Unban' : 'Restore'}</button>`}</td></tr>`));
    panel.onclick = async (e) => { const b = e.target; if (b.dataset.to && confirm(b.dataset.to === 'banned' ? 'Ban this account? The person cannot log in and their listings are hidden until you unban them.' : 'Change this account to ' + b.dataset.to + '?')) { try { await busy(b, () => api('POST', `/admin/users/${b.dataset.id}/status`, { status: b.dataset.to })); if (current === 'users') open('users'); } catch (error) { toast(error.message, true); } } };
  },

  async surveyors() {
    const d = await api('GET', '/admin/surveyors');
    panel.innerHTML = heading('surveyors') + '<p class="muted">Check the licence or registration number before you verify.</p>' + table(['Name', 'Email', 'Phone', 'Licence no.', 'Counties', 'Paid until', 'Verified', ''], d.surveyors.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.email || '')}</td><td>${esc(phoneShow(s.phone))}</td><td>${esc(s.license_no)}</td><td>${esc(s.counties || '')}</td><td>${s.sub_until ? fmtDate(s.sub_until) : '<span class="muted">Not paid</span>'}</td><td>${s.verified ? tag('success').replace('Paid', 'Yes') : tag('new').replace('New', 'No')}</td>
      <td><button class="btn sm ${s.verified ? 'outline' : ''}" data-id="${s.id}" data-v="${s.verified ? 0 : 1}">${s.verified ? 'Remove' : 'Verify'}</button></td></tr>`));
    panel.onclick = async (e) => { const b = e.target; if (b.dataset.v !== undefined) { try { await busy(b, () => api('POST', `/admin/surveyors/${b.dataset.id}/verify`, { verified: b.dataset.v === '1' })); if (current === 'surveyors') open('surveyors'); } catch (error) { toast(error.message, true); } } };
  },

  async mechanics() {
    const d = await api('GET', '/admin/mechanics');
    panel.innerHTML = heading('mechanics') + (d.mechanics.length ? table(['Business', 'Owner', 'Phone', 'Location', 'Paid until', 'Status', ''], d.mechanics.map((m) => `<tr><td>${esc(m.business_name)}</td><td>${esc(m.owner || '')}<br><span class="muted small">${esc(m.email || '')}</span></td><td>${esc(phoneShow(m.phone))}</td><td>${esc(m.town)}, ${esc(m.county)}</td><td>${m.sub_until ? fmtDateTime(m.sub_until) : 'Not paid'}</td><td>${m.hidden ? tag('hidden') : (m.listed ? tag('live') : tag('unpaid'))}</td>
      <td><button class="btn sm ${m.hidden ? '' : 'outline'}" data-mid="${m.user_id}" data-h="${m.hidden ? 0 : 1}">${m.hidden ? 'Unhide' : 'Hide'}</button></td></tr>`)) : '<p class="muted">No mechanics have listed yet.</p>');
    panel.onclick = async (e) => { const b = e.target; if (b.dataset.mid) { try { await busy(b, () => api('POST', `/admin/mechanics/${b.dataset.mid}/hide`, { hidden: b.dataset.h === '1' })); if (current === 'mechanics') open('mechanics'); } catch (error) { toast(error.message, true); } } };
  },

  async fees() {
    const d = await api('GET', '/admin/fees');
    panel.innerHTML = heading('fees') + `<form class="box" id="fees-form" style="max-width:460px"><label for="fee-listing">Listing fee (KES)</label><input id="fee-listing" type="number" min="1" max="250000" step="1" required value="${esc(d.listingFee)}"><p class="hint">Paid by a seller to publish one farm.</p>
      <label for="fee-surveyor" style="margin-top:14px">Broker subscription (KES)</label><input id="fee-surveyor" type="number" min="1" max="250000" step="1" required value="${esc(d.surveyorFee)}"><p class="hint">Paid by a broker to appear in the directory.</p>
      <label for="fee-mechanic" style="margin-top:14px">Mechanic yearly fee (KES)</label><input id="fee-mechanic" type="number" min="1" max="250000" step="1" required value="${esc(d.mechanicFee ?? 700)}"><p class="hint">Paid once a year by a mechanic to appear in the directory.</p>
      <div class="error-msg" id="fees-err" role="alert"></div><button class="btn" style="margin-top:14px">Save fees</button><p class="hint">New fees apply to payments started from now on. Payments already made are not changed.</p></form>`;
    $('#fees-form').onsubmit = async (e) => { e.preventDefault(); $('#fees-err').textContent = ''; try { await busy($('button', e.target), () => api('POST', '/admin/fees', { listingFee: Number($('#fee-listing').value), surveyorFee: Number($('#fee-surveyor').value), mechanicFee: Number($('#fee-mechanic').value) })); toast('Fees saved'); } catch (error) { $('#fees-err').textContent = error.message; } };
  },

  async payments() {
    const d = await api('GET', '/admin/payments');
    panel.innerHTML = heading('payments') + table(['Date', 'Who', 'For', 'Amount', 'Phone', 'Receipt', 'Status'], d.payments.map((p) => `<tr><td>${fmtDateTime(p.created_at)}</td><td>${esc(p.name)}</td><td>${p.kind === 'listing' ? 'Listing #' + p.ref_id : p.kind === 'mechanic' ? 'Mechanic yearly' : 'Broker sub.'}</td><td>${money(p.amount)}</td><td>${esc(phoneShow(p.phone))}</td><td>${esc(p.provider_ref || '')}</td><td>${tag(p.status)}</td></tr>`));
  },
};

// Keep detail selection stable while a record loads; failures remain recoverable.

const ACTION_LABEL = { start_review: 'Start review', request_changes: 'Request changes', approve: 'Approve', reject: 'Reject', suspend: 'Suspend', reinstate: 'Reinstate', revoke: 'Revoke access' };
const NEEDS_REASON = ['request_changes', 'reject', 'suspend', 'reinstate', 'revoke'];
async function applicationDetail(kind, id) {
  const box = $('#application');
  const d = await api('GET', `/admin/applications/${kind}/${id}`);
  const a = d.application, p = d.applicant;
  box.innerHTML = `<div class="box"><div class="status-head"><h2 tabindex="-1">${esc(a.legal_name || p.name)}</h2>${tag(a.status)}</div>
    <p class="muted small">${esc(kind)} application · Account: ${esc(p.name)} (${esc(p.email || 'no email')})${p.legacy ? ' · Existing ' + esc(kind) + ' account' : ''}</p>
    <dl class="facts"><div><dt>Phone</dt><dd>${esc(phoneShow(a.contact_phone) || '—')}</dd></div><div><dt>ID type</dt><dd>${esc(a.id_type || '—')}</dd></div>
    ${kind === 'surveyor' ? `<div><dt>Licence number</dt><dd>${esc(a.license_no || '—')}</dd></div>` : `<div><dt>Listings</dt><dd>${d.related.listings} (${d.related.live_listings} live)</dd></div>`}
    <div><dt>Consent</dt><dd>${a.consented_at ? esc(fmtDate(a.consented_at)) : 'Not given'}</dd></div></dl>
    <h3>Documents</h3>${a.documents.length ? `<ul class="plain">${a.documents.map((x) => `<li>${esc(x.kind === 'gov_id' ? 'Government ID' : 'Licence or registration evidence')}: <a href="/api/admin/applications/${kind}/${id}/documents/${x.id}" target="_blank" rel="noopener noreferrer">Open (${esc(x.content_type)}, ${Math.max(1, Math.round(x.size_bytes / 1024))} KB)</a></li>`).join('')}</ul><p class="hint">Opening a document is recorded in the audit trail.</p>` : '<p class="muted">No documents uploaded.</p>'}
    ${a.decision_reason ? `<div class="notice"><strong>Last decision note</strong><p style="margin:6px 0 0;white-space:pre-wrap">${esc(a.decision_reason)}</p></div>` : ''}
    <div class="actions" id="app-actions">${d.actions.length ? d.actions.map((x) => `<button class="btn sm ${['reject', 'revoke', 'suspend'].includes(x) ? 'danger' : x === 'approve' ? '' : 'outline'}" data-action="${x}">${ACTION_LABEL[x]}</button>`).join('') : '<span class="muted small">No actions available for this status.</span>'}</div>
    <h3>History</h3><ol class="timeline">${d.events.map((e) => `<li><b>${esc(e.action.replace(/_/g, ' '))}</b> · ${esc(fmtDateTime(e.created_at))}${e.reason ? `<br><span class="small">${esc(e.reason)}</span>` : ''}</li>`).join('')}</ol></div>`;
  $('h2', box).focus({ preventScroll: true });
  $('#app-actions', box).onclick = (ev) => {
    const b = ev.target.closest('[data-action]'); if (!b) return;
    const action = b.dataset.action, needs = NEEDS_REASON.includes(action);
    const m = modal(`<h2>${esc(ACTION_LABEL[action])}</h2><form id="decide-form"><p>${esc(a.legal_name || p.name)} · ${esc(kind)}</p>
      ${needs ? '<label for="reason">Reason (shown to the applicant, at least 10 characters)</label><textarea id="reason" required minlength="10" maxlength="1000"></textarea>' : '<p>This will record your decision.</p>'}
      <div class="error-msg" id="decide-err" role="alert"></div><div class="actions"><button class="btn" type="submit">Confirm</button><button class="btn outline" type="button" id="decide-cancel">Cancel</button></div></form>`);
    $('#decide-cancel', m).onclick = () => m.remove();
    $('#decide-form', m).onsubmit = async (e) => {
      e.preventDefault();
      try {
        await busy($('button[type="submit"]', m), () => api('POST', `/admin/applications/${kind}/${id}/decision`, { action, reason: needs ? $('#reason', m).value : undefined, version: a.version }));
        m.remove(); toast('Decision saved'); if (current === 'verification') open('verification');
      } catch (x) {
        $('#decide-err', m).textContent = x.status === 409 ? 'This application changed while you were reviewing it. Close this and reload it to see the latest.' : x.message;
      }
    };
  };
}
async function loadRecord(target, render, id) {
  const container = $('#' + target);
  if (!container || container.getAttribute('aria-busy') === 'true') return;
  container.setAttribute('aria-busy', 'true');
  try { await render(id); }
  catch (error) {
    if (container.isConnected) {
      container.innerHTML = emptyHTML('This record couldn’t load.', error.message, '<button class="btn outline retry-record">Try again</button>');
      $('.retry-record', container).onclick = () => loadRecord(target, render, id);
    }
  } finally { container.setAttribute('aria-busy', 'false'); }
}

const isCar = (l) => l.listing_type === 'vehicle';
async function review(id) {
  const box = $('#review'); box.innerHTML = loadingHTML('Loading listing…');
  const { listing: l, files } = await api('GET', '/admin/listings/' + id);
  if (!box.isConnected) return;
  const car = isCar(l);
  const kindWord = car ? (l.vehicle_class === 'motorbike' ? 'Motorbike' : l.vehicle_class === 'electric_bike' ? 'Electric bike' : 'Car') : '';
  const docs = files.filter((f) => !['photo', 'video'].includes(f.kind)), media = files.filter((f) => ['photo', 'video'].includes(f.kind));
  const label = { title_deed: 'Title deed', search: 'Official search', seller_id: 'Seller ID', logbook: 'Logbook', photo: 'Photo', video: 'Video' };
  const row = (k, v) => v == null || v === '' ? '' : `<tr><td>${k}</td><td>${esc(v)}</td></tr>`;
  const seller = `<tr><td>Seller</td><td>${esc(l.seller_name)} · ${esc(phoneShow(l.seller_phone))}${l.seller_email ? ` · ${esc(l.seller_email)}` : ''}</td></tr>`;
  const facts = car
    ? `<table class="facts small">${seller}${row('Vehicle', kindWord)}${row('Make and model', [l.make, l.model].filter(Boolean).join(' '))}${row('Year', l.year)}${row('Body type', l.body_type)}${row('Mileage', l.mileage_km != null ? Number(l.mileage_km).toLocaleString('en-KE') + ' km' : '')}${row('Fuel', l.fuel)}${row('Transmission', l.transmission)}${row('Condition', l.vehicle_condition)}${row('Engine size', l.engine_cc ? l.engine_cc + ' cc' : '')}${row('Range per charge', l.battery_range_km ? l.battery_range_km + ' km' : '')}<tr><td>Registration number (private)</td><td><b>${esc(l.registration_no || 'Not given')}</b></td></tr></table>`
    : `<table class="facts small">${seller}<tr><td>Parcel number</td><td><b>${esc(l.parcel_no)}</b></td></tr><tr><td>Rates cleared</td><td>${esc(l.rates_cleared)}</td></tr><tr><td>Land Control Board</td><td>${esc(l.lcb_status)}</td></tr><tr><td>Dispute or loan</td><td>${esc(l.disputed)}</td></tr></table>`;
  const checks = car
    ? `<label class="check"><input type="checkbox" id="c-title"> The logbook matches the car and registration number in the listing</label>
      <label class="check"><input type="checkbox" id="c-id"> The seller’s ID matches the owner named on the logbook</label>`
    : `<label class="check"><input type="checkbox" id="c-title"> The title deed and official search match, and the parcel number is correct</label>
      <label class="check"><input type="checkbox" id="c-id"> The ID matches the owner named on the title</label>`;
  const where = `${esc([l.landmark, l.ward, l.subcounty].filter(Boolean).join(' '))}${l.subcounty ? ', ' : ''}${esc(l.county)}`;
  box.innerHTML = `<h2>${esc(car ? carName(l) : l.title)}</h2><p>${tag(l.status)} <b>${money(l.price)}</b>${car ? '' : ` · ${l.size_acres} acres`}${car ? '' : ' · Older land listing'}</p>
    <p class="small">${where}${l.lat ? ` · <a target="_blank" rel="noopener" href="https://www.google.com/maps?q=${l.lat},${l.lng}">Open map pin</a>` : ''}</p>
    <p class="small" style="white-space:pre-wrap">${esc(l.description)}</p>
    ${facts}
    <h3 style="margin-top:14px">Private documents</h3><div class="docs">${docs.map((f) => `<a class="btn sm outline" target="_blank" rel="noopener" href="/api/admin/files/${f.id}">${label[f.kind] || 'Document'}</a>`).join('')}</div>
    <h3 style="margin-top:14px">Photos and video</h3><div class="docs">${media.map((f, i) => `<a target="_blank" rel="noopener" href="/api/admin/files/${f.id}">${label[f.kind]} ${i + 1}</a>`).join('')}</div>
    ${l.is_sample ? '<hr><p class="muted small">This is a sample listing. It has no seller, documents or contact details.</p><div class="error-msg" id="rerr"></div><button class="btn danger sm" id="rm-sample" type="button">Remove this sample</button>' : l.status === 'pending' ? `<hr>${checks}
      <div class="actions"><button class="btn" id="ok">Approve and publish</button></div>
      <label for="why">Or reject, and tell the seller why</label><textarea id="why" style="min-height:70px"></textarea><div class="error-msg" id="rerr"></div><button class="btn danger sm" id="no" style="margin-top:8px">Reject listing</button>` : l.status === 'live' ? '<hr><button class="btn danger sm" id="takedown">Take down (reject)</button><label for="why">Reason for taking down this listing</label><textarea id="why" placeholder="Reason" style="min-height:60px;margin-top:8px"></textarea><div class="error-msg" id="rerr"></div>' : ''}`;
  const act = async (path, body) => { try { await api('POST', `/admin/listings/${id}/${path}`, body); toast('Done'); open('listings'); } catch (e) { $('#rerr').textContent = e.message; } };
  if ($('#rm-sample')) $('#rm-sample').onclick = async () => { if (!confirm('Remove this sample listing?')) return; try { await api('DELETE', `/admin/listings/${id}`); toast('Removed'); open('listings'); } catch (e) { $('#rerr').textContent = e.message; } };
  if ($('#ok')) $('#ok').onclick = () => act('approve', { title_checked: $('#c-title').checked, id_verified: $('#c-id').checked });
  if ($('#no')) $('#no').onclick = () => act('reject', { reason: $('#why').value });
  if ($('#takedown')) $('#takedown').onclick = () => act('reject', { reason: $('#why').value });
}

async function ticket(id) {
  const box = $('#ticket'); box.innerHTML = loadingHTML('Loading conversation…');
  const { ticket: t, messages } = await api('GET', '/admin/tickets/' + id);
  if (!box.isConnected) return;
  box.innerHTML = `<h2>${esc(t.subject)}</h2><p class="small">${esc(t.name)}${t.phone ? ` · <a href="tel:+${esc(t.phone)}">${esc(phoneShow(t.phone))}</a>` : ''}${t.email ? ` · <a href="mailto:${esc(t.email)}">${esc(t.email)}</a>` : ''} ${tag(t.status)}</p>
    ${t.user_id ? '' : '<div class="notice small">This person has no account, so they cannot read your reply here. Please call or message them on WhatsApp.</div>'}
    <div class="thread">${messages.map((m) => `<div class="msg ${m.sender}"><small>${m.sender === 'admin' ? 'You' : esc(t.name)} · ${fmtDateTime(m.created_at)}</small>${esc(m.body)}</div>`).join('')}</div>
    <form id="rep"><label for="rbody">Your reply</label><textarea placeholder="Write your reply..." id="rbody"></textarea><div class="error-msg" id="rerr"></div>
    <div class="actions" style="margin-top:8px"><button class="btn">Send reply</button><button type="button" class="btn outline" id="close">${t.status === 'closed' ? 'Reopen' : 'Close conversation'}</button></div></form>`;
  $('#rep').onsubmit = async (e) => { e.preventDefault(); try { await busy($('button', e.currentTarget), () => api('POST', `/admin/tickets/${id}/reply`, { body: $('#rbody', box).value })); toast('Reply sent'); if (current === 'support') { await open('support'); await loadRecord('ticket', ticket, id); } } catch (x) { if (box.isConnected) $('#rerr', box).textContent = x.message; else toast(x.message, true); } };
  $('#close').onclick = async (e) => { try { await busy(e.currentTarget, () => api('POST', `/admin/tickets/${id}/status`, { status: t.status === 'closed' ? 'open' : 'closed' })); if (current === 'support') open('support'); } catch (error) { toast(error.message, true); } };
}

/* ---------- Session, header and read-only auto refresh ---------- */
const REFRESH_MS = Number(window.ADMIN_REFRESH_MS) || 180_000; // every 3 minutes
const statusEl = $('#refresh-status'), refreshBtn = $('#refresh-now');
let lastOk = null, refreshing = false, notice = '';
const clock = (t) => t.toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function drawStatus() {
  statusEl.textContent = (lastOk ? `Updated ${clock(lastOk)}` : 'Not loaded yet') + ' · refreshes every 3 minutes' + (notice ? ' · ' + notice : '');
}
const loginUrl = () => ADMIN_BASE + '/login?next=' + encodeURIComponent(ADMIN_BASE);
function sessionEnded() {
  if ($('#session-banner')) return;
  const b = document.createElement('div');
  b.id = 'session-banner'; b.className = 'notice bad'; b.setAttribute('role', 'alert');
  b.innerHTML = 'Your session has ended. What is on screen has not been changed. <a class="btn sm" href="' + loginUrl() + '">Sign in again</a>';
  panel.prepend(b);
}
// Text someone is typing, or an open dialog, is never replaced by a refresh.
function hasUnsavedWork() {
  if ($('.overlay')) return true;
  const typed = $$('textarea, input:not([type=search]):not([type=checkbox]):not([type=radio]):not([type=file])', panel).some((el) => el.value !== el.defaultValue);
  const ticked = $$('input[type=checkbox], input[type=radio]', panel).some((el) => el.checked !== el.defaultChecked);
  return typed || ticked;
}
function snapshot() {
  const picked = $('tr.pick.sel, .queue-item.sel', panel);
  return {
    search: $('#table-search')?.value || '',
    picked: picked ? { id: picked.dataset.id, kind: picked.dataset.kind, queue: picked.classList.contains('queue-item') } : null,
    y: window.scrollY, focusId: document.activeElement?.id || '',
  };
}
function restore(snap) {
  const search = $('#table-search');
  if (search && snap.search) { search.value = snap.search; search.oninput?.(); }
  if (snap.picked) {
    const sel = snap.picked.queue ? `.queue-item[data-id="${snap.picked.id}"][data-kind="${snap.picked.kind}"]` : `tr.pick[data-id="${snap.picked.id}"]`;
    $(sel, panel)?.click();
  }
  window.scrollTo(0, snap.y);
  if (snap.focusId) document.getElementById(snap.focusId)?.focus({ preventScroll: true });
}
async function refresh({ manual = false } = {}) {
  if (refreshing || pending || (document.hidden && !manual)) return;
  refreshing = true; refreshBtn.disabled = true; refreshBtn.setAttribute('aria-busy', 'true');
  try {
    const fresh = await api('GET', '/admin/stats'); // read-only, same authenticated API
    stats = fresh; drawSide();
    if (hasUnsavedWork()) { notice = 'lists not reloaded: you have unsaved text'; }
    else {
      const snap = snapshot();
      await views[current]();   // fetches first, then replaces the view; on failure the old view stays
      wireTableSearch();
      restore(snap);
      notice = '';
    }
    $('#session-banner')?.remove();
    lastOk = new Date();
  } catch (e) {
    if (e.status === 401) sessionEnded();
    else notice = e.status === 503 ? 'the database is unavailable; showing the last data loaded' : 'last refresh failed; showing the last data loaded';
  } finally {
    refreshing = false; refreshBtn.disabled = false; refreshBtn.removeAttribute('aria-busy'); drawStatus();
  }
}
refreshBtn.onclick = () => refresh({ manual: true });
setInterval(() => refresh(), REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden && lastOk && Date.now() - lastOk.getTime() >= REFRESH_MS) refresh(); });

$('#logout').onclick = async (e) => {
  try { await busy(e.currentTarget, () => api('POST', '/auth/logout')); } catch { /* still leave */ }
  location.href = ADMIN_BASE + '/login';
};
api('GET', '/config').then((cfg) => {
  const link = $('#site-link');
  if (cfg.publicSiteUrl) { link.href = cfg.publicSiteUrl; link.hidden = false; }
}).catch(() => {});

async function start() {
  let user = null;
  try { user = (await api('GET', '/auth/me')).user; }
  catch (e) {
    panel.innerHTML = emptyHTML('The admin workspace couldn’t start.', e.status === 503 ? 'The database is unavailable right now. Your data is safe. Please try again shortly.' : e.message, '<button class="btn" id="retry-start">Try again</button>');
    $('#retry-start').onclick = start;
    return;
  }
  if (!user) return (location.href = loginUrl());
  if (user.role !== 'admin') { panel.innerHTML = emptyHTML('Administrators only.', 'This account is not an administrator.', '<a class="btn" href="' + ADMIN_BASE + '/login">Sign in with a different account</a>'); return; }
  await open('overview');
  lastOk = new Date(); drawStatus();
}
drawStatus();
start();
