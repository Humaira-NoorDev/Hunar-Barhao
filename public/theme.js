/* Hunar Barhao — visual polish only: motion, responsive helpers and accessibility patches.
   Never touches data, fetch calls, tokens or any page script. */
(function () {
  'use strict';
  var d = document, root = d.documentElement, body = d.body;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var finePointer = window.matchMedia && window.matchMedia('(hover:hover) and (pointer:fine)').matches;
  var path = (location.pathname.split('/').pop() || '').toLowerCase();
  var isHome = body.classList.contains('page-home');
  var isAuth = /^(login|sign_up)/.test(path);
  var isDash = !!d.getElementById('matches-section');
  if (isAuth) body.classList.add('page-auth');

  /* ---------- accessibility: skip link + landmarks ---------- */
  var main = d.querySelector('main');
  if (main) {
    if (!main.id) main.id = 'main-content';
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    var skip = d.createElement('a');
    skip.className = 'hb-skip'; skip.href = '#' + main.id; skip.textContent = 'Skip to main content';
    body.insertBefore(skip, body.firstChild);
  }

  function patchA11y() {
    // decorative icon fonts must not be read out loud
    Array.prototype.forEach.call(d.querySelectorAll('.material-symbols-outlined:not([aria-hidden])'), function (el) {
      el.setAttribute('aria-hidden', 'true');
    });
    // icon-only controls need a name
    Array.prototype.forEach.call(d.querySelectorAll('button, a[href]'), function (el) {
      if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) return;
      if ((el.textContent || '').replace(/\s+/g, '').length) {
        var visible = '';
        Array.prototype.forEach.call(el.childNodes, function (n) {
          if (n.nodeType === 3) visible += n.textContent;
          else if (n.nodeType === 1 && n.getAttribute('aria-hidden') !== 'true') visible += n.textContent;
        });
        if (visible.replace(/\s+/g, '').length) return;
        var icon = el.querySelector('.material-symbols-outlined');
        if (icon) el.setAttribute('aria-label', icon.textContent.trim().replace(/_/g, ' '));
      } else if (el.title) { el.setAttribute('aria-label', el.title); }
    });
    // the injected 'Signed in as' bar must live in a landmark
    Array.prototype.forEach.call(d.querySelectorAll('body > div[class*="bg-[#EEF2FF]"]:not([role])'), function (el) { el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Account status'); });
    Array.prototype.forEach.call(d.querySelectorAll('[role="progressbar"]:not([aria-label]):not([aria-labelledby])'), function (el) { el.setAttribute('aria-label', 'Sessions completed'); });
    // external links opened in a new tab
    Array.prototype.forEach.call(d.querySelectorAll('a[target="_blank"]:not([rel])'), function (a) { a.rel = 'noopener noreferrer'; });
  }
  patchA11y();
  if ('MutationObserver' in window) {
    var pend = false;
    new MutationObserver(function () {
      if (pend) return; pend = true;
      requestAnimationFrame(function () { pend = false; patchA11y(); });
    }).observe(body, { childList: true, subtree: true });
  }

  // Dashboard modal + toast semantics, Esc to close, focus handling
  var modal = d.getElementById('skill-modal');
  if (modal) {
    var box = modal.firstElementChild, ttl = modal.querySelector('h3');
    if (box) { box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); }
    if (box && ttl) { ttl.id = ttl.id || 'skill-modal-title'; box.setAttribute('aria-labelledby', ttl.id); }
    var opener = null, wasHidden = modal.classList.contains('hidden');
    new MutationObserver(function () {
      var hidden = modal.classList.contains('hidden');
      if (wasHidden && !hidden) {
        opener = d.activeElement;
        var first = modal.querySelector('input'); if (first) setTimeout(function () { first.focus(); }, 60);
      } else if (!wasHidden && hidden && opener && opener.focus) { opener.focus(); }
      wasHidden = hidden;
    }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    d.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
        var c = modal.querySelector('button[aria-label]'); if (c) c.click();
      }
      if (e.key === 'Tab' && !modal.classList.contains('hidden')) {   // keep focus inside the dialog
        var f = modal.querySelectorAll('button:not([disabled]),input,a[href]');
        if (!f.length) return;
        var a = f[0], z = f[f.length - 1];
        if (e.shiftKey && d.activeElement === a) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && d.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    });
  }
  var toast = d.getElementById('toast');
  if (toast) { toast.setAttribute('role', 'status'); toast.setAttribute('aria-live', 'polite'); }

  /* ---------- header shadow + scroll progress + back to top ---------- */
  var hdr = d.querySelector('header');
  var top = d.createElement('button');
  top.type = 'button'; top.className = 'hb-top'; top.setAttribute('aria-label', 'Back to top');
  top.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  top.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); });
  body.appendChild(top);
  var ticking = false;
  function onScroll() {
    ticking = false;
    var y = window.scrollY, h = root.scrollHeight - window.innerHeight;
    root.style.setProperty('--p', h > 0 ? Math.min(1, y / h).toFixed(4) : 0);
    if (hdr) hdr.classList.toggle('is-scrolled', y > 8);
    top.classList.toggle('show', y > 700);
  }
  window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  onScroll();

  /* ---------- ambient blobs ---------- */
  function addBlobs(host) {
    if (!host || reduce) return;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.style.isolation = 'isolate';
    var w = d.createElement('div'); w.className = 'hb-blobs'; w.setAttribute('aria-hidden', 'true');
    w.innerHTML = '<span class="hb-blob b1"></span><span class="hb-blob b2"></span><span class="hb-blob b3"></span>';
    host.insertBefore(w, host.firstChild);
  }
  if (isHome) addBlobs(d.querySelector('section[aria-labelledby="hero-heading"]'));
  if (isAuth) {
    var panel = d.querySelector('[class*="md:w-[45%]"]');
    if (panel) { panel.classList.add('hb-panel'); addBlobs(panel); }
  }
  if (!isHome && !isAuth && !reduce) {   // app pages: soft ambient glow fixed behind the content
    var fx = d.createElement('div'); fx.className = 'hb-blobs hb-fixed'; fx.setAttribute('aria-hidden', 'true');
    fx.innerHTML = '<span class="hb-blob b1"></span><span class="hb-blob b2"></span><span class="hb-blob b3"></span>';
    body.insertBefore(fx, body.firstChild);
  }

  /* ---------- Home: floating hero cards + live skill ticker ---------- */
  if (isHome) {
    if (!reduce) {
      var cards = d.querySelectorAll('[class*="rounded-2xl"][class*="shadow-sm"][class*="relative"]');
      for (var i = 0; i < cards.length && i < 2; i++) { cards[i].classList.add('hb-float'); cards[i].style.animationDelay = (i * -3.5) + 's'; }
    }
    var tags = d.querySelectorAll('[data-purpose="skill-tag-cloud"] > button');
    var hero = d.querySelector('section[aria-labelledby="hero-heading"]');
    if (tags.length && hero) {
      var items = [];
      Array.prototype.forEach.call(tags, function (b) {
        var dot = b.querySelector('span'), lbl = b.querySelectorAll('span')[1];
        if (!lbl) return;
        items.push('<span class="hb-tick"><i style="background:' + (dot ? getComputedStyle(dot).backgroundColor : '#4F46E5') + '"></i>' + lbl.textContent.trim() + '</span>');
      });
      var t = d.createElement('div'); t.className = 'hb-ticker'; t.setAttribute('aria-hidden', 'true');
      t.innerHTML = '<div class="hb-ticker-track">' + items.join('') + items.join('') + '</div>';
      hero.parentNode.insertBefore(t, hero.nextSibling);
    }
  }

  /* ---------- Dashboard: mobile bottom navigation ---------- */
  var mainNav = d.getElementById('main-nav');
  if (isDash && mainNav) {
    var icons = ['space_dashboard', 'swap_horiz', 'group'];
    var bn = d.createElement('nav'); bn.className = 'hb-bottomnav'; bn.setAttribute('aria-label', 'Quick navigation');
    Array.prototype.forEach.call(mainNav.querySelectorAll('a'), function (a, n) {
      var l = d.createElement('a'); l.href = a.getAttribute('href');
      l.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">' + (icons[n] || 'circle') + '</span><span>' + a.textContent.trim() + '</span>';
      if (n === 0) l.setAttribute('aria-current', 'true');
      bn.appendChild(l);
    });
    body.appendChild(bn); body.classList.add('has-bottomnav');
    var links = bn.querySelectorAll('a');
    function mark(href) { Array.prototype.forEach.call(links, function (x) { if (x.getAttribute('href') === href) x.setAttribute('aria-current', 'true'); else x.removeAttribute('aria-current'); }); }
    if ('IntersectionObserver' in window) {
      var spy = new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) mark(e.target.id === 'active-section' ? '#dashboard' : '#' + e.target.id); });
      }, { rootMargin: '-35% 0px -55% 0px' });
      ['matches-section', 'swaps-section', 'active-section'].forEach(function (id) { var el = d.getElementById(id); if (el) spy.observe(el); });
    }
  }

  /* ---------- scroll reveal ---------- */
  if (!reduce && 'IntersectionObserver' in window) {
    var vh = window.innerHeight || 800, tagged = [];
    function tag(el, kind, delay) {
      var r = el.getBoundingClientRect();
      if (r.height === 0 || r.top < vh * 0.92 || el.closest('[data-reveal]')) return;
      el.setAttribute('data-reveal', kind || ''); el.style.setProperty('--d', (delay || 0) + 's'); tagged.push(el);
    }
    Array.prototype.forEach.call(d.querySelectorAll('section:not(#skills), .page-home .grid > *'), function (el) {
      var sib = el.parentElement ? Array.prototype.indexOf.call(el.parentElement.children, el) : 0;
      tag(el, '', (sib % 4) * 0.09);
    });
    var sk = d.querySelector('#skills .max-w-6xl');
    if (sk) Array.prototype.forEach.call(sk.children, function (c) {
      if (c.getAttribute('data-purpose') === 'skill-tag-cloud') Array.prototype.forEach.call(c.children, function (b, n) { tag(b, 'pop', Math.min(n, 12) * 0.05); });
      else tag(c, '', 0);
    });
    if (tagged.length) {
      root.classList.add('hb-js');
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
      }, { threshold: 0, rootMargin: '0px 0px -8% 0px' });
      tagged.forEach(function (el) { io.observe(el); });
    }
  }

  /* ---------- cursor spotlight + gentle 3D tilt on cards ---------- */
  if (finePointer && !reduce) {
    var sel = '#matches-grid > div, #active-list > div, #waiting-list > div, #tab-incoming > div, #tab-sent > div, .page-home .grid > [class*="rounded-"][class*="border"], .page-home .hb-float, #skills-note';
    var tiltSel = '#matches-grid > div, .page-home .hb-float';
    var cur = null;
    d.addEventListener('pointermove', function (e) {
      var c = e.target.closest && e.target.closest(sel);
      if (cur && cur !== c) reset(cur);
      cur = c; if (!c) return;
      var r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      c.classList.add('hb-spot');
      c.style.setProperty('--mx', x + 'px'); c.style.setProperty('--my', y + 'px');
      if (c.matches(tiltSel)) {
        c.classList.add('hb-tilt');
        c.style.setProperty('--ry', (((x / r.width) - .5) * 6).toFixed(2) + 'deg');
        c.style.setProperty('--rx', ((.5 - (y / r.height)) * 6).toFixed(2) + 'deg');
        c.style.setProperty('--ty', '-4px');
      }
    }, { passive: true });
    root.addEventListener('mouseleave', function () { if (cur) reset(cur); cur = null; });
    function reset(c) { c.classList.remove('hb-tilt'); c.style.removeProperty('--rx'); c.style.removeProperty('--ry'); c.style.removeProperty('--ty'); }
  }
})();
