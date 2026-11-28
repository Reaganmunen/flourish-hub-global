/* ============================================================
   FlourishHub admin: shared shell
   Every admin page (except login.html) has:
     <div class="admin-shell">
       <aside id="admin-sidebar"></aside>
       <main class="admin-main">...page content...</main>
     </div>
   Set window.ACTIVE_ADMIN_NAV before this script runs.
   guardAdmin() redirects to login if there's no usable session.
   ============================================================ */

async function guardAdmin() {
  let token = AUTH.getAdminToken();
  if (!token) {
    const ok = await tryRefreshAdmin();
    if (!ok) { window.location.href = '/admin/login.html'; return null; }
  }
  try {
    const { admin } = await api('/admin/auth/me', { admin: true });
    AUTH.setAdmin(admin);
    return admin;
  } catch (e) {
    window.location.href = '/admin/login.html';
    return null;
  }
}

function renderAdminSidebar(admin) {
  const host = document.getElementById('admin-sidebar');
  if (!host) return;
  const active = window.ACTIVE_ADMIN_NAV || '';
  const isOwner = admin && admin.role === 'owner';
  const item = (href, icon, label, key) =>
    `<a href="${href}" class="${active === key ? 'active' : ''}"><i class="bi ${icon}"></i> ${label}</a>`;

  host.innerHTML = `
    <a href="/admin/dashboard.html" class="brand-mark">
      <img src="/assets/images/logo-flourishhub.jpeg" alt="FlourishHub" class="brand-logo-img" style="filter:none;">
      <span>FlourishHub</span>
    </a>
    <div class="side-label">Overview</div>
    ${item('/admin/dashboard.html', 'bi-grid', 'Dashboard', 'dashboard')}
    <div class="side-label">Promote</div>
    ${item('/admin/events.html', 'bi-calendar-event', 'Events &amp; campaigns', 'events')}
    ${item('/admin/newsletters.html', 'bi-envelope-paper-heart', 'Newsletters', 'newsletters')}
    <div class="side-label">Catalog</div>
    ${item('/admin/books.html', 'bi-journal-bookmark', 'Books', 'books')}
    ${item('/admin/posts.html', 'bi-file-earmark-text', 'Articles', 'posts')}
    ${item('/admin/podcasts.html', 'bi-mic', 'Podcasts', 'podcasts')}
    ${item('/admin/gallery.html', 'bi-collection', 'Gallery', 'gallery')}
    ${item('/admin/media.html', 'bi-images', 'Media library', 'media')}
    ${item('/admin/taxonomy.html', 'bi-tags', 'Categories & tags', 'taxonomy')}
    <div class="side-label">Enquiries</div>
    <a href="/admin/enquiries.html" class="${active === 'enquiries' ? 'active' : ''}"><i class="bi bi-inbox"></i> Enquiries <span class="nav-count" id="enq-count" style="display:none;"></span></a>
    <div class="side-label">Sales</div>
    ${item('/admin/orders.html', 'bi-receipt', 'Orders', 'orders')}
    ${isOwner ? `<div class="side-label">Team</div>${item('/admin/users.html', 'bi-people', 'Publisher accounts', 'users')}` : ''}
    <div class="side-label">&nbsp;</div>
    <a href="#" id="admin-logout"><i class="bi bi-box-arrow-left"></i> Log out</a>
    <div style="margin-top:1.2rem; padding:0.7rem; font-size:0.78rem; color:#8b8d97;">
      Signed in as<br><strong style="color:#d6d7dd;">${escapeHtml(admin ? admin.fullName || admin.email : '')}</strong>
    </div>`;

  // Show how many enquiries are waiting. Failure here must never break the page.
  api('/contact/manage?pageSize=1', { admin: true }).then((r) => {
    const badge = document.getElementById('enq-count');
    if (badge && r.newCount > 0) { badge.textContent = r.newCount; badge.style.display = 'inline-block'; }
  }).catch(() => {});

  document.getElementById('admin-logout').addEventListener('click', async (e) => {
    e.preventDefault();
    try { await api('/admin/auth/logout', { method: 'POST', admin: true }); } catch (_) {}
    AUTH.logoutAdmin();
    window.location.href = '/admin/login.html';
  });
}

async function initAdminPage() {
  const admin = await guardAdmin();
  if (!admin) return null;
  renderAdminSidebar(admin);
  return admin;
}


/* ============================================================
   File uploads
   With R2 storage the browser uploads DIRECTLY to Cloudflare using a presigned URL
   (big videos never pass through our server). With local storage it posts to the server.
   purpose: 'image' | 'gallery' | 'book' | 'podcast' | 'general'. It decides public vs private.
   Usage:  const media = await uploadMedia(file, 'podcast', { onProgress: (pct) => ... });
   ============================================================ */
let _uploadCfg = null;
async function getUploadConfig() {
  if (!_uploadCfg) _uploadCfg = await api('/admin/media/config', { admin: true });
  return _uploadCfg;
}

function putWithProgress(url, file, headers, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    Object.entries(headers || {}).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error('Upload to storage failed (' + xhr.status + '). Check the bucket CORS settings.')));
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection and the bucket CORS settings.'));
    xhr.send(file);
  });
}

async function uploadMedia(file, purpose = 'general', { altText = '', onProgress } = {}) {
  const cfg = await getUploadConfig();
  if (cfg.maxUploadMb && file.size > cfg.maxUploadMb * 1024 * 1024) {
    throw new Error(`"${file.name}" is larger than the ${cfg.maxUploadMb} MB limit`);
  }
  if (cfg.directUpload) {
    const pre = await api('/admin/media/presign', { method: 'POST', admin: true,
      body: { fileName: file.name, mimeType: file.type, size: file.size, purpose } });
    await putWithProgress(pre.uploadUrl, file, pre.headers, onProgress);
    const { media } = await api('/admin/media/complete', { method: 'POST', admin: true,
      body: { key: pre.key, fileName: file.name, mimeType: file.type, altText, purpose } });
    return media;
  }
  const fd = new FormData();
  fd.append('purpose', purpose);
  if (altText) fd.append('altText', altText);
  fd.append('file', file);
  const { media } = await api('/admin/media', { method: 'POST', admin: true, isForm: true, body: fd });
  if (onProgress) onProgress(100);
  return media;
}

/* Replaces every <span class="cur-code"> with the store currency (e.g. KES). */
CONFIG_READY.then((c) => document.querySelectorAll('.cur-code').forEach((el) => { el.textContent = c.currency || STORE.currency; }));
document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('.cur-code').forEach((el) => { el.textContent = STORE.currency; }));
