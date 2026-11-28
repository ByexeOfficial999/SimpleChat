// Animasi jaring partikel untuk halaman login / buat username.
// Hanya berjalan saat #setup-screen terlihat, dan warnanya mengikuti tema sistem.
(function () {
  var screen = document.getElementById('setup-screen');
  var canvas = document.getElementById('particle-canvas');
  if (!screen || !canvas) return;

  var ctx = canvas.getContext('2d');
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var particles = [];
  var width = 0, height = 0, dpr = 1;
  var rafId = null;
  var color = '25, 168, 121';
  var pointer = { x: null, y: null };
  var LINK_DIST = 130;
  var POINTER_DIST = 170;

  function readColor() {
    var v = getComputedStyle(document.documentElement).getPropertyValue('--particle-rgb').trim();
    if (v) color = v;
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = screen.clientWidth;
    height = screen.clientHeight;
    if (!width || !height) return;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var target = Math.max(36, Math.min(110, Math.round((width * height) / 14000)));
    while (particles.length < target) particles.push(makeParticle());
    if (particles.length > target) particles.length = target;
    particles.forEach(function (p) {
      if (p.x > width) p.x = Math.random() * width;
      if (p.y > height) p.y = Math.random() * height;
    });
  }

  function makeParticle() {
    var angle = Math.random() * Math.PI * 2;
    var speed = 0.15 + Math.random() * 0.35;
    return {
      x: Math.random() * (width || 300),
      y: Math.random() * (height || 600),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 1.2 + Math.random() * 1.6
    };
  }

  function draw(step) {
    ctx.clearRect(0, 0, width, height);
    var i, j, p, q, dx, dy, d;

    for (i = 0; i < particles.length; i++) {
      p = particles[i];
      if (step) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > width) p.vx *= -1;
        if (p.y < 0 || p.y > height) p.vy *= -1;
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(' + color + ', .75)';
      ctx.fill();

      for (j = i + 1; j < particles.length; j++) {
        q = particles[j];
        dx = p.x - q.x;
        dy = p.y - q.y;
        d = Math.sqrt(dx * dx + dy * dy);
        if (d < LINK_DIST) {
          ctx.strokeStyle = 'rgba(' + color + ',' + (0.38 * (1 - d / LINK_DIST)).toFixed(3) + ')';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
          ctx.stroke();
        }
      }

      if (pointer.x !== null) {
        dx = p.x - pointer.x;
        dy = p.y - pointer.y;
        d = Math.sqrt(dx * dx + dy * dy);
        if (d < POINTER_DIST) {
          ctx.strokeStyle = 'rgba(' + color + ',' + (0.55 * (1 - d / POINTER_DIST)).toFixed(3) + ')';
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.stroke();
        }
      }
    }
  }

  function loop() {
    draw(true);
    rafId = requestAnimationFrame(loop);
  }

  function isVisible() {
    return !screen.classList.contains('hidden') && !document.hidden;
  }

  function start() {
    if (rafId !== null || !isVisible()) return;
    readColor();
    resize();
    if (reduceMotion.matches) { draw(false); return; }
    rafId = requestAnimationFrame(loop);
  }

  function stop() {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
  }

  function sync() { if (isVisible()) start(); else stop(); }

  // Mulai/berhenti saat layar login ditampilkan/disembunyikan oleh app.js
  new MutationObserver(sync).observe(screen, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', sync);

  window.addEventListener('resize', function () {
    if (isVisible()) { resize(); if (reduceMotion.matches) draw(false); }
  });

  // Ikuti perubahan tema terang/gelap sistem secara langsung
  var scheme = window.matchMedia('(prefers-color-scheme: dark)');
  var onScheme = function () { readColor(); if (isVisible() && reduceMotion.matches) draw(false); };
  if (scheme.addEventListener) scheme.addEventListener('change', onScheme);
  else if (scheme.addListener) scheme.addListener(onScheme);

  // Interaksi: garis mengikuti jari / kursor
  screen.addEventListener('pointermove', function (e) {
    var rect = screen.getBoundingClientRect();
    pointer.x = e.clientX - rect.left;
    pointer.y = e.clientY - rect.top;
  });
  screen.addEventListener('pointerleave', function () { pointer.x = pointer.y = null; });
  screen.addEventListener('pointerup', function (e) {
    if (e.pointerType !== 'mouse') pointer.x = pointer.y = null;
  });

  sync();
})();
