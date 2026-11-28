/* FlourishHub programmes pages: scroll reveal, journey tabs, chooser, enquiry bar.
   Loaded only on the programme pages. Content is fully visible without it. */
(function () {
  var root = document.documentElement;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  root.classList.add('pg-js');

  // ---- scroll reveal ----
  var items = Array.prototype.slice.call(document.querySelectorAll('[data-rv]'));
  if (reduce || !('IntersectionObserver' in window)) {
    items.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    items.forEach(function (el) {
      var step = parseInt(el.getAttribute('data-rv'), 10) || 0;
      el.style.setProperty('--d', Math.min(step, 6) * 80 + 'ms');
      io.observe(el);
    });
  }

  // ---- journey tabs ----
  Array.prototype.forEach.call(document.querySelectorAll('[data-stepper]'), function (box) {
    var tabs = Array.prototype.slice.call(box.querySelectorAll('[role="tab"]'));
    var panels = Array.prototype.slice.call(box.querySelectorAll('[role="tabpanel"]'));
    if (!tabs.length || tabs.length !== panels.length) return;

    function select(i, focus) {
      tabs.forEach(function (t, j) {
        var on = i === j;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
        t.classList.toggle('on', on);
        panels[j].hidden = !on;
        panels[j].classList.toggle('on', on);
      });
      if (focus) tabs[i].focus();
    }

    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { select(i); });
      t.addEventListener('keydown', function (e) {
        var k = e.key, n = tabs.length;
        if (k === 'ArrowDown' || k === 'ArrowRight') { e.preventDefault(); select((i + 1) % n, true); }
        else if (k === 'ArrowUp' || k === 'ArrowLeft') { e.preventDefault(); select((i - 1 + n) % n, true); }
        else if (k === 'Home') { e.preventDefault(); select(0, true); }
        else if (k === 'End') { e.preventDefault(); select(n - 1, true); }
      });
    });
    select(0);
  });

  // ---- "where do I start" chooser: jump to the programme and mark its cover ----
  Array.prototype.forEach.call(document.querySelectorAll('[data-choose]'), function (a) {
    a.addEventListener('click', function () {
      var id = a.getAttribute('href').replace('#', '');
      var row = document.getElementById(id);
      if (!row) return;
      var cover = row.querySelector('.pg-cover');
      if (!cover) return;
      setTimeout(function () {
        cover.classList.add('flash');
        setTimeout(function () { cover.classList.remove('flash'); }, 1800);
      }, reduce ? 0 : 450);
    });
  });

  // ---- enquiry bar: appears once the hero has scrolled away, hides near the end ----
  var bar = document.getElementById('pg-sticky');
  var hero = document.querySelector('.pg-hero');
  if (bar && hero && 'IntersectionObserver' in window) {
    var heroOut = false, endIn = false;
    function sync() { bar.classList.toggle('show', heroOut && !endIn); }
    new IntersectionObserver(function (es) { heroOut = !es[0].isIntersecting; sync(); }).observe(hero);
    var end = document.querySelectorAll('.pg-final, #site-footer');
    var endIo = new IntersectionObserver(function (es) {
      es.forEach(function (e) { e.target.__in = e.isIntersecting; });
      endIn = Array.prototype.some.call(end, function (n) { return n.__in; });
      sync();
    });
    Array.prototype.forEach.call(end, function (n) { endIo.observe(n); });
  }
})();
