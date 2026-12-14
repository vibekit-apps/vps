// The starter page's script: names the page, sends the contact form, shows the
// gallery, and shows the owner their messages. Plain browser JS, no build step. Replace what the app does
// not need; keep textContent (never innerHTML) for anything a visitor wrote.
(function () {
  var $ = function (id) { return document.getElementById(id); };

  // Name the page after its subdomain only while it still says the starter's
  // "Your app". A real name written into index.html is left alone.
  var sub = location.hostname.split('.')[0];
  if (sub && sub !== 'localhost') {
    var pretty = sub.replace(/-[a-z0-9]{4}$/i, '').replace(/-/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); }) || sub;
    [$('app-name'), document.querySelector('.brand-name')].forEach(function (el) {
      if (el && el.textContent.trim() === 'Your app') el.textContent = pretty;
    });
    if (document.title === 'Your app') document.title = pretty;
    if ($('open-chat')) $('open-chat').href = 'https://app.vibekit.bot/app/' + sub;
  }

  // The contact / booking form -> POST /api/contact (lib/inbox.js).
  var form = $('contact');
  var status = $('contact-status');
  var sendButton = form && form.querySelector('button');
  if (form && status && sendButton) form.addEventListener('submit', function (e) {
    e.preventDefault();
    var button = sendButton;
    var data = {};
    new FormData(form).forEach(function (v, k) { data[k] = String(v); });
    status.textContent = '';
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        status.dataset.state = res.ok ? 'ok' : 'error';
        if (res.ok) { form.reset(); status.textContent = 'Thank you, your message was sent.'; }
        else status.textContent = res.d.error || 'That did not send. Please try again.';
      })
      .catch(function () { status.dataset.state = 'error'; status.textContent = 'That did not send. Check your connection and try again.'; })
      .then(function () { button.removeAttribute('aria-busy'); button.disabled = false; });
  });

  // The owner signs in through VibeKit; the preview frame drops this app's cookies, so there
  // the link opens a real tab instead (target=_blank).
  var ownerLink = $('owner-link');
  if (ownerLink && window.top !== window) ownerLink.target = '_blank';

  // Messages, for the owner only: /api/messages answers 403 to everyone else.
  var inbox = $('inbox');
  var ownerHref = ownerLink && ownerLink.getAttribute('href');
  var ownerText = ownerLink && ownerLink.textContent;
  var epoch = 0; // a list read that began before a refusal must not draw after it
  var refused = function (r) { return r.status === 401 || r.status === 403; };
  // The owner's session ended: nothing private stays on screen and the sign-in link comes back.
  function signedOut() {
    epoch += 1;
    if (inbox) { inbox.textContent = ''; $('inbox-section').hidden = true; }
    isOwner = false;
    if (photoForm) photoForm.hidden = true;
    if (photos) photos.querySelectorAll('figure button').forEach(function (b) { b.remove(); });
    if (ownerLink) { ownerLink.textContent = ownerText; if (ownerHref) ownerLink.setAttribute('href', ownerHref); }
  }
  function show(rows) {
    inbox.textContent = '';
    if (!rows.length) { var none = document.createElement('div'); none.className = 'empty'; none.textContent = 'No messages yet.'; inbox.appendChild(none); return; }
    rows.forEach(function (m) {
      var card = document.createElement('article');
      var head = document.createElement('header');
      var who = document.createElement('strong'); who.textContent = m.name + ' · ' + m.email;
      var when = document.createElement('span'); when.textContent = (m.when ? m.when + ' · ' : '') + new Date(m.createdAt).toLocaleString();
      head.appendChild(who); head.appendChild(when);
      var body = document.createElement('p'); body.textContent = m.message;
      var del = document.createElement('button'); del.className = 'secondary'; del.textContent = 'Delete';
      del.addEventListener('click', function () {
        del.disabled = true;
        fetch('/api/messages?id=' + encodeURIComponent(m.id), { method: 'DELETE' })
          .then(function (r) {
            if (refused(r)) return signedOut();
            if (!r.ok) throw new Error('failed');
            return load();
          })
          .catch(function () { del.disabled = false; del.textContent = 'Could not delete, try again'; });
      });
      card.appendChild(head); card.appendChild(body); card.appendChild(del);
      inbox.appendChild(card);
    });
  }
  function load() {
    var mine = epoch += 1;
    return fetch('/api/messages').then(function (r) {
      if (refused(r)) { if (mine === epoch) signedOut(); return null; }
      return r.ok ? r.json() : null;
    }).then(function (rows) { if (rows && mine === epoch) show(rows); });
  }
  // The photo gallery (lib/gallery.js): everyone sees the photos; the owner also gets
  // the add form and a Remove button on each. Hidden for visitors while it is empty.
  var photos = $('photos');
  var photoForm = $('photo-add');
  var photoStatus = $('photo-status');
  var isOwner = false;
  function showGallery(on) {
    document.querySelectorAll('[data-gallery]').forEach(function (el) { el.hidden = !on; });
  }
  function drawPhotos(rows) {
    photos.textContent = '';
    showGallery(rows.length > 0 || isOwner);
    if (!rows.length) { var none = document.createElement('div'); none.className = 'empty'; none.textContent = 'No photos yet. Add the first one above.'; photos.appendChild(none); return; }
    rows.forEach(function (p) {
      var fig = document.createElement('figure');
      var img = document.createElement('img'); img.src = p.url; img.alt = p.caption || ''; img.loading = 'lazy';
      fig.appendChild(img);
      if (p.caption) { var cap = document.createElement('figcaption'); cap.textContent = p.caption; fig.appendChild(cap); }
      if (isOwner) {
        var del = document.createElement('button'); del.className = 'secondary'; del.textContent = 'Remove';
        del.addEventListener('click', function () {
          del.disabled = true;
          fetch('/api/photos?id=' + encodeURIComponent(p.id), { method: 'DELETE' })
            .then(function (r) {
              if (refused(r)) { signedOut(); return loadPhotos(); }
              if (!r.ok) throw new Error('failed');
              return loadPhotos();
            })
            .catch(function () { del.disabled = false; del.textContent = 'Could not remove, try again'; });
        });
        fig.appendChild(del);
      }
      photos.appendChild(fig);
    });
  }
  var photoRead = 0;
  function loadPhotos() {
    var mine = photoRead += 1;
    return fetch('/api/photos').then(function (r) { return r.ok ? r.json() : null; })
      .then(function (rows) { if (rows && mine === photoRead) drawPhotos(rows); })
      .catch(function () { /* offline: the page is the same without the photos */ });
  }
  if (photoForm) photoForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var button = photoForm.querySelector('button');
    var file = photoForm.photo.files[0];
    if (!file) return;
    photoStatus.textContent = '';
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    shrinkPhoto(file)
      .then(function (photo) {
        return fetch('/api/photos', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: photo.dataUrl, caption: photoForm.caption.value }) });
      })
      .then(function (r) {
        if (refused(r)) { signedOut(); return loadPhotos(); }
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) throw new Error(d.error || 'That photo did not upload. Please try again.');
          photoForm.reset();
          photoStatus.textContent = 'Added.';
          return loadPhotos();
        });
      })
      .catch(function (err) { photoStatus.textContent = err.message || 'That photo did not upload. Check your connection and try again.'; })
      .then(function () { button.removeAttribute('aria-busy'); button.disabled = false; });
  });
  if (photos) loadPhotos();

  fetch('/api/owner/me').then(function (r) { return r.json(); }).then(function (me) {
    if (!me.owner) return;
    if (ownerLink) { ownerLink.textContent = 'Signed in as owner'; ownerLink.removeAttribute('href'); }
    if (photos) { isOwner = true; if (photoForm) photoForm.hidden = false; loadPhotos(); }
    if (!inbox) return;
    $('inbox-section').hidden = false;
    return load();
  }).catch(function () { /* not signed in, or offline: the page is the same without the list */ });
})();
