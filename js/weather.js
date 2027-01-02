/* ==========================================================================
   LIVE WEATHER EFFECTS  (weather.js)
   Shows the real current weather of one fixed place and lets visitors turn on a
   matching effect on the page: rain, storm, sun rays, clouds, fog, night stars.

   - Data: Open-Meteo (free, no API key). https://open-meteo.com
   - Adds a switch row inside the settings panel (#settingsPanel .settings-body).
     If the panel is missing, it adds a small floating button (bottom-left).
   - Off by default. The choice is saved in localStorage ("pk-weather").
   - Snow and weather never run together: it sends "pk:weather-on" when it
     starts, and turns itself off when it hears "pk:snow-on".

   - The city name is never shown on the page, only the weather.
   - Runs in dark mode only: turning it on switches the site to dark mode,
     and switching to light mode turns it off.
   - Effects sit behind the page content (so text stays clear). Only fog and
     the lightning flash go over the content.
   TO CHANGE THE CITY: edit lat and lon in CONFIG below.
   ========================================================================== */
(function () {
  'use strict';

  /* ── CONFIG: change these when the city changes ───────────────────────── */
  var CONFIG = {
    lat: 26.8467,
    lon: 80.9462,
    refreshMinutes: 5,       // how often the real weather is fetched again
    storageKey: 'pk-weather',
    hotFrom: 35              // °C from which the "very hot" note shows
  };

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ── Weather code (WMO) → our effect ──────────────────────────────────── */
  var TYPES = {
    clear:   { icon: '☀️', en: 'Sunny',          th: 'แดดจ้า' },
    night:   { icon: '🌙', en: 'Clear night',    th: 'คืนฟ้าโปร่ง' },
    partly:  { icon: '⛅', en: 'Partly cloudy',  th: 'มีเมฆบางส่วน' },
    cloudy:  { icon: '☁️', en: 'Cloudy',         th: 'เมฆมาก' },
    fog:     { icon: '🌫️', en: 'Foggy',          th: 'หมอกลง' },
    drizzle: { icon: '🌦️', en: 'Light rain',     th: 'ฝนปรอย' },
    rain:    { icon: '🌧️', en: 'Raining',        th: 'ฝนตก' },
    storm:   { icon: '⛈️', en: 'Thunderstorm',   th: 'พายุฝนฟ้าคะนอง' },
    snow:    { icon: '❄️', en: 'Snowing',        th: 'หิมะตก' }
  };

  function classify(code, isDay) {
    if (code === 0 || code === 1) return isDay ? 'clear' : 'night';
    if (code === 2) return isDay ? 'partly' : 'night';
    if (code === 3) return 'cloudy';
    if (code === 45 || code === 48) return 'fog';
    if (code >= 51 && code <= 57) return 'drizzle';
    if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
    if (code >= 95) return 'storm';
    return isDay ? 'partly' : 'night';
  }

  /* ── State ────────────────────────────────────────────────────────────── */
  var st = { on: false, data: null, type: null, failed: false, canvas: null, ctx: null, raf: 0, parts: [],
             splashes: [], boostUntil: 0, flash: 0, timer: 0, lastFetch: 0, w: 0, h: 0, sunPhase: 0 };

  function isTh() { return document.documentElement.lang === 'th'; }
  // This site uses <html class="light"> for light mode; no class means dark.
  function isDark() { return !document.documentElement.classList.contains('light'); }
  // turn the site's dark mode on (uses the site's own Dark mode switch so it is saved too)
  function goDark() {
    if (isDark()) return;
    var d = document.getElementById('darkToggle');
    if (d) { d.checked = true; d.dispatchEvent(new Event('change')); }
    else document.documentElement.classList.remove('light');
  }
  function save(v) { try { localStorage.setItem(CONFIG.storageKey, v ? '1' : '0'); } catch (e) {} }
  function saved() { try { return localStorage.getItem(CONFIG.storageKey) === '1'; } catch (e) { return false; } }
  // Last weather is cached so a new page starts the effect instantly (no wait for the network)
  function cacheWrite(d) { try { localStorage.setItem(CONFIG.storageKey + '-data', JSON.stringify({ d: d, t: Date.now() })); } catch (e) {} }
  function cacheRead() {
    try {
      var o = JSON.parse(localStorage.getItem(CONFIG.storageKey + '-data'));
      if (o && o.d && Date.now() - o.t < 6 * 3600000) return o;
    } catch (e) {}
    return null;
  }

  /* ── CSS (injected) ───────────────────────────────────────────────────── */
  function injectCSS() {
    var css =
      // below the nav (z 100) and the settings panel (z 999), like the snow
      // behind the page content (content sits at z-index 1); fog goes on top of it
      '#weather-canvas{position:fixed;inset:0;width:100%;height:100%;z-index:0;pointer-events:none}' +
      '#weather-tint{position:fixed;inset:0;z-index:0;pointer-events:none;opacity:0;transition:opacity 1.2s}' +
      'body.wx-fog #weather-canvas{z-index:48}body.wx-fog #weather-tint{z-index:47}' +
      '#weather-tint.on{opacity:1}' +
      '#weather-flash{position:fixed;inset:0;z-index:48;pointer-events:none;background:#fff;opacity:0}' +
      '.wx-chip{display:none;margin:12px 0 4px;padding:10px 12px;border:1px solid rgba(59,130,246,.45);' +
      'border-radius:10px;background:rgba(59,130,246,.1);color:var(--text,#e2e8f0);font-family:inherit;font-weight:500;' +
      'font-size:13px;line-height:1.45;cursor:pointer;text-align:left;width:100%;transition:background .2s,transform .15s}' +
      '.wx-chip.show{display:block}' +
      '.wx-chip:hover{background:rgba(59,130,246,.2)}.wx-chip:active{transform:scale(.98)}' +
      '.wx-chip:focus-visible{outline:2px solid var(--accent,#3b82f6);outline-offset:2px}' +
      '.wx-chip small{display:block;color:var(--muted,#94a3b8);font-size:12px;margin-top:3px}' +
      'html.light .wx-chip{background:#eff6ff;border-color:#bfdbfe;color:#0f172a}' +
      'html.light .wx-chip small{color:#475569}' +
      '.wx-float{position:fixed;left:16px;bottom:16px;z-index:90;display:flex;gap:8px;align-items:center;' +
      'padding:8px 12px;border-radius:24px;border:1px solid rgba(59,130,246,.6);background:var(--surface,#0e1420);' +
      'color:var(--text,#e2e8f0);font:600 13px system-ui,sans-serif;cursor:pointer}';
    var el = document.createElement('style');
    el.id = 'weather-css';
    el.textContent = css;
    document.head.appendChild(el);
  }

  /* ── Fetch the real weather ───────────────────────────────────────────── */
  function fetchWeather() {
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + CONFIG.lat + '&longitude=' + CONFIG.lon +
      '&current=temperature_2m,weather_code,is_day,wind_speed_10m&timezone=auto';
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      var c = j.current;
      var d = { code: c.weather_code, temp: Math.round(c.temperature_2m), isDay: c.is_day === 1, wind: c.wind_speed_10m };
      st.failed = false;
      st.lastFetch = Date.now();
      cacheWrite(d);
      setData(d);
    }).catch(function () {
      if (!st.data) { st.failed = true; renderChip(); }   // "unavailable"
    });
  }

  function setData(d) {
    st.data = d;
    st.type = classify(d.code, d.isDay);
    renderChip();
    if (st.on) startEffect();
  }

  /* ── UI: switch row + chip ────────────────────────────────────────────── */
  var chipEl, inputEl, rowEl, floatEl;

  function labelText() {
    return isTh() ? 'สภาพอากาศสด' : 'Live weather';
  }

  function renderChip() {
    if (!chipEl) return;
    var rowLabel = rowEl && rowEl.querySelector('.wx-label');
    if (rowLabel) rowLabel.textContent = '🌦️ ' + labelText();
    if (!st.data) {
      if (st.failed) {
        chipEl.innerHTML = isTh() ? 'ไม่สามารถโหลดสภาพอากาศได้' : 'Weather unavailable right now';
        chipEl.classList.add('show');
      }
      return;
    }
    var t = TYPES[st.type], d = st.data;
    var hot = d.temp >= CONFIG.hotFrom;
    var line = t.icon + ' ' + (isTh() ? t.th : t.en) + ' · ' + d.temp + '°C';
    var hint;
    if (!isDark() && !st.on) hint = st.offByLight ? (isTh() ? 'ใช้ได้ในโหมดมืดเท่านั้น' : 'Live weather works in dark mode')
                                              : (isTh() ? 'เปิดสวิตช์ (จะเปลี่ยนเป็นโหมดมืด)' : 'Switch on to see it (turns on dark mode)');
    else if (reduceMotion) hint = isTh() ? 'ปิดภาพเคลื่อนไหวไว้' : 'Animations are off on this device';
    else hint = st.on ? (isTh() ? 'แตะเพื่อดูเอฟเฟกต์อีกครั้ง' : 'Tap to replay the effect')
                      : (isTh() ? 'เปิดสวิตช์เพื่อดูเอฟเฟกต์' : 'Switch on to see it on the page');
    if (hot) hint += isTh() ? ' · ร้อนมาก ดื่มน้ำเยอะๆ' : ' · Very hot, stay cool';
    chipEl.innerHTML = line + '<small>' + hint + '</small>';
    chipEl.classList.add('show');
    if (floatEl) floatEl.firstChild.nodeValue = t.icon + ' ';
  }

  function sync() {
    if (inputEl) inputEl.checked = st.on;
    renderChip();
  }

  function buildUI() {
    var body = document.querySelector('#settingsPanel .settings-body');
    chipEl = document.createElement('button');
    chipEl.type = 'button';
    chipEl.className = 'wx-chip';
    if (body) {
      // Same markup as the site's other rows (label + checkbox switch)
      rowEl = document.createElement('label');
      rowEl.className = 'setting-row wx-row';
      rowEl.innerHTML = '<span class="label wx-label">🌦️ ' + labelText() + '</span>' +
        '<span class="switch"><input type="checkbox" id="weatherToggle"><span class="track"></span></span>';
      body.appendChild(rowEl);
      body.appendChild(chipEl);
      inputEl = rowEl.querySelector('#weatherToggle');
      inputEl.addEventListener('change', function () { setOn(inputEl.checked); });
    } else {
      // Fallback: small floating button
      floatEl = document.createElement('button');
      floatEl.type = 'button';
      floatEl.className = 'wx-float';
      floatEl.appendChild(document.createTextNode('🌦️ '));
      var span = document.createElement('span');
      span.textContent = labelText();
      floatEl.appendChild(span);
      floatEl.addEventListener('click', function () { setOn(!st.on); });
      chipEl.style.cssText = 'position:fixed;left:16px;bottom:64px;z-index:90;width:auto;max-width:260px;background:var(--surface,#0e1420)';
      document.body.appendChild(chipEl);
      document.body.appendChild(floatEl);
    }
    chipEl.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!st.data) return;
      if (!st.on) setOn(true); else replay();
      // close the settings panel so the effect can be seen
      var closeBtn = document.getElementById('settingsClose');
      var panel = document.getElementById('settingsPanel');
      if (closeBtn && panel && panel.classList.contains('open')) setTimeout(function () { closeBtn.click(); }, 150);
    });
  }

  /* ── Effects ──────────────────────────────────────────────────────────── */
  function ensureCanvas() {
    if (st.canvas) return;
    st.tint = document.createElement('div'); st.tint.id = 'weather-tint'; document.body.appendChild(st.tint);
    st.canvas = document.createElement('canvas');
    st.canvas.id = 'weather-canvas';
    st.canvas.setAttribute('aria-hidden', 'true');
    st.ctx = st.canvas.getContext('2d');
    document.body.appendChild(st.canvas);
    st.flashEl = document.createElement('div'); st.flashEl.id = 'weather-flash'; document.body.appendChild(st.flashEl);
    resize();
  }
  function resize() {
    if (!st.canvas) return;
    var r = Math.min(window.devicePixelRatio || 1, 2);
    st.w = window.innerWidth; st.h = window.innerHeight;
    st.canvas.width = st.w * r; st.canvas.height = st.h * r;
    st.ctx.setTransform(r, 0, 0, r, 0, 0);
    if (st.on) { seed(); if (st.type === 'night') showMoon(true); }
  }
  function rnd(a, b) { return a + Math.random() * (b - a); }

  function count(base) {
    var area = st.w * st.h / (1280 * 720);
    return Math.round(Math.min(1.4, Math.max(0.35, area)) * base);
  }

  function seed() {
    var n, i, t = st.type; st.parts = []; st.splashes = []; st.shooting = []; st.nextShoot = 0;
    if (t === 'rain' || t === 'drizzle' || t === 'storm') {
      // twice as many drops as normal; the extra half only shows during a replay
      n = count(t === 'drizzle' ? 90 : t === 'rain' ? 220 : 340) * 2;
      for (i = 0; i < n; i++) st.parts.push({ x: rnd(0, st.w), y: rnd(0, st.h), l: rnd(10, 24), v: rnd(11, 19) });
    } else if (t === 'snow') {
      n = count(140) * 2;
      for (i = 0; i < n; i++) st.parts.push(window.PKSnow ? window.PKSnow.make(st.w, st.h, false)
                                                : { x: rnd(0, st.w), y: rnd(0, st.h), r: rnd(1, 3.2), v: rnd(.6, 1.8), s: rnd(0, 6.28) });
    } else if (t === 'clear' || t === 'partly') {
      n = count(34) * 2;
      for (i = 0; i < n; i++) st.parts.push({ x: rnd(0, st.w), y: rnd(0, st.h), r: rnd(1, 2.6), v: rnd(.15, .5), s: rnd(0, 6.28) });
    } else if (t === 'night') {
      n = count(110);
      for (i = 0; i < n; i++) st.parts.push({ x: rnd(0, st.w), y: rnd(0, st.h * .75), r: Math.random() < .18 ? rnd(1.8, 2.8) : rnd(.6, 1.4), s: rnd(0, 6.28), f: rnd(.6, 2) });
    } else if (t === 'cloudy') {
      n = 8;
      for (i = 0; i < n; i++) st.parts.push({ x: rnd(-300, st.w), y: rnd(0, st.h * .6), w: rnd(300, 600), v: rnd(.08, .28), o: rnd(.1, .22) });
    } else if (t === 'fog') {
      // fog banks over the whole screen, top to bottom
      n = count(16);
      for (i = 0; i < n; i++) st.parts.push({ x: rnd(-400, st.w), y: rnd(-50, st.h + 50), w: rnd(450, 900), v: rnd(.1, .35), o: rnd(.14, .3) });
    }
  }

  function tintFor(t) {
    var d = isDark();
    var map = {
      rain: d ? 'rgba(20,35,60,0.14)' : 'rgba(70,95,130,0.07)',
      drizzle: d ? 'rgba(20,35,60,0.09)' : 'rgba(70,95,130,0.045)',
      storm: d ? 'rgba(10,15,30,0.2)' : 'rgba(40,55,85,0.12)',
      cloudy: d ? 'rgba(30,30,40,0.11)' : 'rgba(110,115,125,0.07)',
      // fog: a haze over the whole page, light enough that text stays readable
      fog: d ? 'rgba(150,160,175,0.16)' : 'rgba(255,255,255,0.2)',
      // night: a dark sky from the top, so the stars read as stars
      night: d ? 'linear-gradient(180deg, rgba(5,8,25,0.35) 0%, rgba(5,8,25,0.12) 60%, rgba(5,8,25,0) 100%)'
               : 'linear-gradient(180deg, rgba(23,37,84,0.55) 0%, rgba(23,37,84,0.22) 45%, rgba(23,37,84,0) 80%)',
      clear: 'radial-gradient(ellipse at 85% -10%, rgba(255,214,120,0.175), rgba(255,214,120,0.0) 55%)',
      partly: 'radial-gradient(ellipse at 85% -10%, rgba(255,214,120,0.11), rgba(255,214,120,0.0) 55%)',
      snow: d ? 'rgba(40,55,90,0.075)' : 'rgba(120,150,200,0.04)'
    };
    return map[t] || 'transparent';
  }

  // a 4-point twinkle star
  function sparkle(c, x, y, r) {
    c.beginPath();
    c.moveTo(x, y - r * 3);
    c.quadraticCurveTo(x, y, x + r * 3, y);
    c.quadraticCurveTo(x, y, x, y + r * 3);
    c.quadraticCurveTo(x, y, x - r * 3, y);
    c.quadraticCurveTo(x, y, x, y - r * 3);
    c.fill();
  }

  function frame(now) {
    st.raf = 0;
    if (!st.on || document.hidden) return;
    var c = st.ctx, t = st.type, p, i;
    // k goes 1 → 0 over the 5 s after a replay; boost is the speed factor
    var k = Math.max(0, Math.min(1, (st.boostUntil - now) / 5000));
    var boost = 1 + k * 1.2;
    var half = Math.ceil(st.parts.length / 2);
    var shown = (t === 'rain' || t === 'drizzle' || t === 'storm' || t === 'snow' || t === 'clear' || t === 'partly')
      ? Math.round(half + (st.parts.length - half) * k) : st.parts.length;
    c.clearRect(0, 0, st.w, st.h);
    var dark = isDark();

    if (t === 'rain' || t === 'drizzle' || t === 'storm') {
      c.lineWidth = t === 'drizzle' ? 1 : 1.4;
      c.strokeStyle = dark ? 'rgba(200,222,255,0.5)' : 'rgba(45,85,150,0.55)';
      c.beginPath();
      var slant = t === 'storm' ? 0.35 : 0.18;
      for (i = 0; i < st.parts.length; i++) {
        p = st.parts[i];
        if (i < shown) { c.moveTo(p.x, p.y); c.lineTo(p.x - p.l * slant, p.y + p.l); }
        p.y += p.v * boost; p.x -= p.v * slant * boost;
        if (p.y > st.h) { if (i < shown && st.splashes.length < 80 && Math.random() < .25) st.splashes.push({ x: p.x, y: st.h - 2, r: 1, life: 1 });
                          p.y = -20; p.x = rnd(0, st.w + 100); }
        if (p.x < -20) p.x = st.w + 10;
      }
      c.stroke();
      for (i = st.splashes.length - 1; i >= 0; i--) {
        var s = st.splashes[i]; s.r += .6; s.life -= .06;
        if (s.life <= 0) { st.splashes.splice(i, 1); continue; }
        c.strokeStyle = (dark ? 'rgba(200,222,255,' : 'rgba(45,85,150,') + (s.life * .5) + ')';
        c.beginPath(); c.ellipse(s.x, s.y, s.r * 2, s.r * .7, 0, 0, 6.28); c.stroke();
      }
      if (t === 'storm') {
        if (st.flash <= 0 && Math.random() < .004 * boost) st.flash = 1;
        if (st.flash > 0) { st.flashEl.style.opacity = String(st.flash * .25); st.flash -= .07; }
        else st.flashEl.style.opacity = '0';
      }
    } else if (t === 'snow' && window.PKSnow) {
      var so = { speed: boost, wind: window.PKSnow.windAt(now), color: dark ? '255,255,255' : '96,128,176' };
      for (i = 0; i < st.parts.length; i++) { so.skip = i >= shown; window.PKSnow.draw(c, st.parts[i], st.w, st.h, so); }
    } else if (t === 'snow') {
      c.fillStyle = dark ? 'rgba(255,255,255,.85)' : 'rgba(255,255,255,.95)';
      c.strokeStyle = 'rgba(90,120,170,.5)';
      for (i = 0; i < st.parts.length; i++) {
        p = st.parts[i]; p.s += .02; p.y += p.v * boost; p.x += Math.sin(p.s) * .5;
        if (p.y > st.h + 5) { p.y = -5; p.x = rnd(0, st.w); }
        if (i < shown) { c.beginPath(); c.arc(p.x, p.y, p.r, 0, 6.28); c.fill(); if (!dark) c.stroke(); }
      }
    } else if (t === 'clear' || t === 'partly') {
      // warm sun rays from the top right + floating gold dust; a replay makes them brighter
      st.sunPhase += .004 * boost;
      var glow = (.28 + Math.sin(st.sunPhase) * .05) * (1 + k * .8);
      var g = c.createRadialGradient(st.w * .92, -st.h * .05, 0, st.w * .92, -st.h * .05, st.h * 1.1);
      g.addColorStop(0, 'rgba(255,220,130,' + glow + ')');
      g.addColorStop(1, 'rgba(255,220,130,0)');
      c.fillStyle = g; c.fillRect(0, 0, st.w, st.h);
      c.save(); c.translate(st.w * .92, -st.h * .05);
      for (i = 0; i < 6; i++) {
        var a = 1.7 + i * .22 + Math.sin(st.sunPhase + i) * .03;
        c.beginPath(); c.moveTo(0, 0);
        c.lineTo(Math.cos(a) * st.h * 1.4, Math.sin(a) * st.h * 1.4);
        c.lineTo(Math.cos(a + .06) * st.h * 1.4, Math.sin(a + .06) * st.h * 1.4);
        c.closePath(); c.fillStyle = 'rgba(255,225,150,' + ((t === 'clear' ? .07 : .04) * (dark ? 1 : 1.8) * (1 + k * 1.5)) + ')'; c.fill();
      }
      c.restore();
      c.fillStyle = dark ? 'rgba(240,200,110,.7)' : 'rgba(190,130,20,.8)';
      for (i = 0; i < shown; i++) {
        p = st.parts[i]; p.s += .02; p.y -= p.v * boost; p.x += Math.sin(p.s) * .3;
        if (p.y < -5) { p.y = st.h + 5; p.x = rnd(0, st.w); }
        c.globalAlpha = .4 + Math.sin(p.s * 2) * .3; c.beginPath(); c.arc(p.x, p.y, p.r, 0, 6.28); c.fill();
      }
      c.globalAlpha = 1;
    } else if (t === 'night') {
      drawMoon(c);
      // stars: big ones twinkle as 4-point sparkles, small ones as dots
      c.shadowColor = 'rgba(255,246,216,0.9)';
      for (i = 0; i < st.parts.length; i++) {
        p = st.parts[i]; p.s += .03 * p.f * boost;
        var tw = Math.abs(Math.sin(p.s));
        c.globalAlpha = .2 + tw * .5;
        c.fillStyle = '#FFF6D8';
        if (p.r > 1.7) { c.shadowBlur = 5; sparkle(c, p.x, p.y, p.r * (.5 + tw * .35)); c.shadowBlur = 0; }
        else { c.beginPath(); c.arc(p.x, p.y, p.r, 0, 6.28); c.fill(); }
      }
      c.globalAlpha = 1;
      // shooting stars: one every few seconds, a burst on replay
      if (now > st.nextShoot) { st.shooting.push(newShoot()); st.nextShoot = now + rnd(4000, 9000); }
      for (i = st.shooting.length - 1; i >= 0; i--) {
        var m = st.shooting[i];
        m.x += m.vx; m.y += m.vy; m.life -= .012;
        if (m.life <= 0 || m.x < -200 || m.y > st.h) { st.shooting.splice(i, 1); continue; }
        var tail = c.createLinearGradient(m.x, m.y, m.x - m.vx * 14, m.y - m.vy * 14);
        tail.addColorStop(0, 'rgba(255,250,235,' + m.life + ')');
        tail.addColorStop(1, 'rgba(255,250,235,0)');
        c.strokeStyle = tail; c.lineWidth = 2;
        c.beginPath(); c.moveTo(m.x, m.y); c.lineTo(m.x - m.vx * 14, m.y - m.vy * 14); c.stroke();
      }
    } else if (t === 'cloudy' || t === 'fog') {
      // a replay makes the clouds / fog thicker and faster for a few seconds
      for (i = 0; i < st.parts.length; i++) {
        p = st.parts[i]; p.x += p.v * (1 + k * 4); if (p.x > st.w + 100) p.x = -p.w;
        var gr = c.createRadialGradient(p.x + p.w / 2, p.y, 0, p.x + p.w / 2, p.y, p.w / 2);
        var base = t === 'fog' ? (dark ? '175,185,200' : '255,255,255') : (dark ? '150,150,165' : '110,130,160');
        var op = p.o * (t === 'fog' ? (dark ? 1.1 : 1.05) : (dark ? 1 : 1.3)) * (1 + k * .6);
        gr.addColorStop(0, 'rgba(' + base + ',' + op + ')');
        gr.addColorStop(1, 'rgba(' + base + ',0)');
        c.fillStyle = gr; c.fillRect(p.x, p.y - p.w / 2, p.w, p.w);
      }
    }
    st.raf = requestAnimationFrame(frame);
  }

  /* ── Moon: real phase for today, craters, soft terminator ─────────────── */
  function moonPhase() {   // 0 = new moon, 0.5 = full moon
    var days = (Date.now() - Date.UTC(2000, 0, 6, 18, 14)) / 86400000;
    var p = (days % 29.530588853) / 29.530588853;
    return p < 0 ? p + 1 : p;
  }
  function buildMoon(R) {
    var S = R * 2 + 6, C = S / 2;
    function cv() { var e = document.createElement('canvas'); e.width = e.height = S; return e; }
    // surface texture
    var tex = cv(), g = tex.getContext('2d');
    g.save(); g.beginPath(); g.arc(C, C, R, 0, 6.2832); g.clip();
    var base = g.createRadialGradient(C - R * .35, C - R * .35, R * .1, C, C, R * 1.05);
    base.addColorStop(0, '#fbf8ee'); base.addColorStop(.6, '#e4dfd0'); base.addColorStop(1, '#b8b19f');
    g.fillStyle = base; g.fillRect(0, 0, S, S);
    try { g.filter = 'blur(' + (R / 14).toFixed(1) + 'px)'; } catch (e) {}
    [[-.3, -.22, .34, .24], [.22, -.34, .22, .2], [.16, .06, .3, .22], [-.12, .38, .2, .16], [.4, .28, .15, .14], [-.48, .12, .14, .12]]
      .forEach(function (m) { g.fillStyle = 'rgba(118,112,98,' + m[3] + ')'; g.beginPath(); g.arc(C + m[0] * R, C + m[1] * R, m[2] * R, 0, 6.2832); g.fill(); });
    try { g.filter = 'none'; } catch (e) {}
    [[.3, .46, .09], [-.44, -.08, .07], [.04, -.56, .06], [-.22, .58, .05], [.52, -.12, .06], [-.52, -.42, .05], [.1, .3, .04]]
      .forEach(function (k) {
        var x = C + k[0] * R, y = C + k[1] * R, r = k[2] * R;
        g.fillStyle = 'rgba(95,90,80,.32)'; g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fill();
        g.strokeStyle = 'rgba(255,255,255,.3)'; g.lineWidth = Math.max(.6, r * .25);
        g.beginPath(); g.arc(x, y, r, 2.2, 5.4); g.stroke();
      });
    g.restore();
    // lit part for today's phase (a little is always lit so the moon stays visible)
    var p = moonPhase(), k = Math.cos(p * 6.2832);
    k = Math.min(k, .72);
    var mask = cv(), m = mask.getContext('2d');
    try { m.filter = 'blur(' + Math.max(.8, R / 18).toFixed(1) + 'px)'; } catch (e) {}
    m.fillStyle = '#fff';
    var waxing = p < .5;
    m.beginPath(); m.arc(C, C, R, -Math.PI / 2, Math.PI / 2, !waxing); m.closePath(); m.fill();
    m.globalCompositeOperation = k > 0 ? 'destination-out' : 'source-over';
    m.beginPath(); m.ellipse(C, C, Math.max(.01, R * Math.abs(k)), R, 0, 0, 6.2832); m.fill();
    // put it together: faint earthshine disc + the lit part
    var out = cv(), o = out.getContext('2d');
    o.globalAlpha = .16; o.drawImage(tex, 0, 0); o.globalAlpha = 1;
    var lit = cv(), l = lit.getContext('2d');
    l.drawImage(tex, 0, 0); l.globalCompositeOperation = 'destination-in'; l.drawImage(mask, 0, 0);
    o.drawImage(lit, 0, 0);
    return { img: out, R: R, S: S };
  }
  // The moon sits in the hero background (above its network lines, below the text).
  // Without a hero it is drawn on the weather canvas instead.
  function moonHost() { return document.querySelector('.hero-bg'); }
  function paintMoon(c, mx, my, R) {
    if (!st.moon || st.moon.R !== R) st.moon = buildMoon(R);
    var halo = c.createRadialGradient(mx, my, R * .8, mx, my, R * 5);
    halo.addColorStop(0, 'rgba(255,246,220,.22)'); halo.addColorStop(1, 'rgba(255,246,220,0)');
    c.fillStyle = halo; c.fillRect(mx - R * 5, my - R * 5, R * 10, R * 10);
    c.drawImage(st.moon.img, mx - st.moon.S / 2, my - st.moon.S / 2);
  }
  function showMoon(on) {
    var host = moonHost();
    if (!host) return;
    var R = window.innerWidth < 640 ? 17 : 24, size = R * 10;
    if (on) {
      if (!st.moonEl || st.moonEl.R !== R) {
        if (st.moonEl) st.moonEl.remove();
        var el = document.createElement('canvas');
        el.className = 'wx-moon'; el.setAttribute('aria-hidden', 'true');
        var r = Math.min(window.devicePixelRatio || 1, 2);
        el.width = size * r; el.height = size * r;
        el.style.cssText = 'position:absolute;pointer-events:none;width:' + size + 'px;height:' + size + 'px;' +
          'right:' + (window.innerWidth < 640 ? -40 : 'calc(14% - ' + size / 2 + 'px)') + ';top:' + ((window.innerWidth < 640 ? 100 : 118) - size / 2) + 'px;' +
          'opacity:0;transition:opacity 1.2s';
        var c = el.getContext('2d'); c.scale(r, r);
        paintMoon(c, size / 2, size / 2, R);
        el.R = R;
        host.appendChild(el);
        st.moonEl = el;
      }
      requestAnimationFrame(function () { if (st.moonEl) st.moonEl.style.opacity = '1'; });
    } else if (st.moonEl) {
      st.moonEl.style.opacity = '0';
    }
  }
  function drawMoon(c) {
    if (moonHost()) return;   // shown in the hero instead
    var R = st.w < 640 ? 17 : 24;
    paintMoon(c, st.w * .86, st.w < 640 ? 100 : 118, R);
  }

  function newShoot() {
    var sp = rnd(7, 11);
    return { x: rnd(st.w * .3, st.w * 1.05), y: rnd(0, st.h * .35), vx: -sp, vy: sp * .45, life: 1 };
  }

  function startEffect() {
    if (!st.type) return;
    if (reduceMotion) { stopEffect(); return; }
    ensureCanvas();
    document.body.classList.toggle('wx-fog', st.type === 'fog');
    showMoon(st.type === 'night');
    st.tint.style.background = tintFor(st.type);
    st.tint.classList.add('on');
    seed();
    if (!st.raf) st.raf = requestAnimationFrame(frame);
  }

  function stopEffect() {
    cancelAnimationFrame(st.raf); st.raf = 0;
    if (st.canvas) st.ctx.clearRect(0, 0, st.w, st.h);
    if (st.tint) st.tint.classList.remove('on');
    if (st.flashEl) st.flashEl.style.opacity = '0';
    document.body.classList.remove('wx-fog');
    showMoon(false);
  }

  function replay() {
    st.boostUntil = performance.now() + 5000;
    if (st.type === 'storm') st.flash = 1;
    if (st.type === 'night' && !reduceMotion) {
      // a small burst of shooting stars
      for (var i = 0; i < 4; i++) (function (d) { setTimeout(function () { if (st.on && st.type === 'night') st.shooting.push(newShoot()); }, d); })(i * 450);
    }
  }

  function setOn(v) {
    if (st.on === v) { sync(); return; }
    st.on = v;
    save(v);
    if (v) {
      st.offByLight = false;
      goDark();
      document.dispatchEvent(new CustomEvent('pk:weather-on'));   // tells the snow code to stop
      if (!st.data) fetchWeather();
      startEffect();
      replay();
    } else {
      stopEffect();
    }
    sync();
  }

  /* ── Init ─────────────────────────────────────────────────────────────── */
  function init() {
    injectCSS();
    buildUI();
    window.addEventListener('resize', function () { clearTimeout(st.rt); st.rt = setTimeout(resize, 200); });
    document.addEventListener('pk:lang', function () { renderChip(); });
    document.addEventListener('pk:snow-on', function () { if (st.on) { st.on = false; save(false); stopEffect(); sync(); } });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        if (Date.now() - st.lastFetch > CONFIG.refreshMinutes * 60000) fetchWeather();
        if (st.on && st.type && !reduceMotion && !st.raf) st.raf = requestAnimationFrame(frame);
      }
    });
    // theme changes recolour the tint
    // light mode turns the weather off (it is made for dark mode)
    new MutationObserver(function () {
      if (!isDark() && st.on) { st.on = false; st.offByLight = true; save(false); stopEffect(); sync(); }
      else renderChip();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    if (saved() && !isDark()) { st.offByLight = true; save(false); }
    else if (saved()) {
      st.on = true;
      document.dispatchEvent(new CustomEvent('pk:weather-on'));
    }
    var c = cacheRead();
    if (c) { st.lastFetch = c.t; setData(c.d); }          // instant, from the last visit
    if (!c || Date.now() - c.t > CONFIG.refreshMinutes * 60000) fetchWeather();
    st.timer = setInterval(fetchWeather, CONFIG.refreshMinutes * 60000);
    sync();
  }

  // For testing / demos:  PKWeather.simulate(61, 27, true)   (code, °C, isDay)
  window.PKWeather = {
    simulate: function (code, temp, isDay) {
      clearInterval(st.timer); st.timer = 0;
      st.failed = false;
      setData({ code: code, temp: temp == null ? 28 : temp, isDay: isDay !== false, wind: 5 });
      if (st.on) replay();
    },
    config: CONFIG
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
