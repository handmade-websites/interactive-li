/* A year of sun, wind and light in one country. Its name, the year and the place come from the selected dataset.
   Shows one run of IES Optimiser: available solar power sets the clouds, available wind power the turbines, demand the trains.
   Astronomy moves the sun. One clock drives everything. */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ simulation */

  /* Inputs and outputs of one run of IES Optimiser, from the archived dispatch: 8760 hourly values each, in MW */
  if (!window.CONFIG || !window.RUN) { loadingError('The simulation data is unavailable. Please open the complete offline copy.'); return; }
  var DEMAND = RUN.profiles[RUN.result.demand.e.profile], WIND = window.MERIT.availability(CONFIG.turbines), PV = window.MERIT.availability(CONFIG.clouds);
  var PRICE = RUN.result.demand.e.shadow_prices.demand_match;          // marginal cost of the system per MWh, in CONFIG.currency

  /* ------------------------------------------------------------------ clock */

  var HOURS = 8760;
  var HOURS_PER_SECOND = 24 / 5;                       // at speed 1. Keep below 3 days a second (speed 15): day and night would flash dangerously
  var clock = { t: 0, playing: false, speed: 0.25 };      // t: hours since 1 January, 00:00 UTC
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // Keep the 365-day model calendar intact even when the display year has a leap day.
  var displayYear = new Date().getFullYear();
  function dayOfYear(date) { return Math.floor((date - Date.UTC(CONFIG.year, 0, 1)) / 864e5); }     // 0 to 364

  function hourIndex() { return Math.min(HOURS - 1, Math.floor(clock.t)); }

  function modelTime(h) {
    return new Date(Date.UTC(CONFIG.year, 0, 1, h));
  }

  /* ------------------------------------------------------------------ small mathematics */

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function mix(a, b, k) { return a + (b - a) * k; }
  function step(a, b, x) { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }
  function rgb(hex) { return [hex >> 16, hex >> 8 & 255, hex & 255]; }
  function mixC(a, b, k) { return [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)]; }
  function mulC(a, b) { return [a[0] * b[0] / 255, a[1] * b[1] / 255, a[2] * b[2] / 255]; }
  function hex(c) { return (clamp(c[0], 0, 255) << 16) | (clamp(c[1], 0, 255) << 8) | clamp(c[2], 0, 255); }
  function css(c, a) { return 'rgba(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ',' + (a === undefined ? 1 : a) + ')'; }
  function table(rows) {                               // colours between key values
    rows = rows.map(function (r) { return [r[0]].concat(r.slice(1).map(rgb)); });
    return function (x, col) {
      var i = 1;
      if (x <= rows[0][0]) return rows[0][col];
      while (i < rows.length && rows[i][0] < x) i++;
      if (i === rows.length) return rows[i - 1][col];
      return mixC(rows[i - 1][col], rows[i][col], (x - rows[i - 1][0]) / (rows[i][0] - rows[i - 1][0]));
    };
  }
  function random(seed) {                              // same landscape at every visit
    return function () {
      seed = seed + 0x6D2B79F5 | 0;
      var x = Math.imul(seed ^ seed >>> 15, 1 | seed);
      x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x;
      return ((x ^ x >>> 14) >>> 0) / 4294967296;
    };
  }

  /* ------------------------------------------------------------------ astronomy */

  var RAD = Math.PI / 180, LATITUDE = CONFIG.latitude * RAD, LONGITUDE = CONFIG.longitude;

  /* Direction of the sun: elevation in degrees, and a vector to the east, up and north (Spencer's series, about 0.3 degrees) */
  function sun(t) {
    var g = 2 * Math.PI * (t - 12) / HOURS;
    var dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    var eot = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    var angle = (t * 15 + LONGITUDE + eot / 4 - 180) * RAD;     // zero when the sun is due south
    var up = Math.sin(LATITUDE) * Math.sin(dec) + Math.cos(LATITUDE) * Math.cos(dec) * Math.cos(angle);
    var east = -Math.cos(dec) * Math.sin(angle);
    var north = Math.cos(LATITUDE) * Math.sin(dec) - Math.sin(LATITUDE) * Math.cos(dec) * Math.cos(angle);
    return { up: up, east: east, north: north, elevation: Math.asin(up) / RAD, west: Math.atan2(-east, -north) / RAD };
  }

  /* ------------------------------------------------------------------ cloudiness, 0 to 1, for each hour */

  /* Output divided by the height of the sun is compared with the third best value at the same hour within
     15 days. Hours with a low sun are not judged: they take a value between those of the evening and the morning. */
  var CLOUD = (function () {
    var ratio = [], raw = [], h, d, day, near, last = -1;
    for (h = 0; h < HOURS; h++) {
      var s = sun(h + 0.5);
      ratio.push(s.elevation > 9 ? PV[h] / s.up : null);
    }
    for (h = 0; h < HOURS; h++) {
      if (ratio[h] === null) { raw.push(null); continue; }
      near = [];
      for (d = -15; d <= 15; d++) {
        day = ratio[h + 24 * d];
        if (day !== undefined && day !== null) near.push(day);
      }
      near.sort(function (a, b) { return b - a; });
      raw.push(clamp(1 - ratio[h] / near[Math.min(2, near.length - 1)], 0, 1));
    }
    for (h = 0; h <= HOURS; h++) {
      if (h < HOURS && raw[h] === null) continue;
      for (d = last + 1; d < h; d++) {
        raw[d] = last < 0 ? raw[h] : h === HOURS ? raw[last] : mix(raw[last], raw[h], (d - last) / (h - last));
      }
      last = h;
    }
    return raw.map(function (c, i) { return ((raw[i - 1] === undefined ? c : raw[i - 1]) + 2 * c + (raw[i + 1] === undefined ? c : raw[i + 1])) / 4; });
  })();

  function between(series, t) {                        // hourly values belong to the middle of their hour
    var x = clamp(t - 0.5, 0, HOURS - 1), i = Math.floor(x);
    return mix(series[i], series[Math.min(HOURS - 1, i + 1)], x - i);
  }

  /* 0 at the lowest value of the year, 1 at the highest */
  function shares(series) {
    var low = Math.min.apply(null, series), high = Math.max.apply(null, series);
    return series.map(function (v) { return (v - low) / (high - low); });
  }
  var WIND_SHARE = shares(WIND), DEMAND_SHARE = shares(DEMAND);

  /* ------------------------------------------------------------------ colours */

  var SKY = table([                                    // elevation: top, middle, horizon
    [-18, 0x070d26, 0x0f1c42, 0x22336a], [-9, 0x0b1638, 0x202e68, 0x4a4a80], [-3, 0x1f3472, 0x6e5f98, 0xe28d6c],
    [1, 0x3b66a8, 0xc3a0a6, 0xffb274], [9, 0x4488c8, 0x98c2e0, 0xffe2b6], [25, 0x3a88d2, 0x80beea, 0xd4ebf6], [65, 0x2a78cc, 0x68b0e8, 0xc2e4f6]]);
  var LIGHT = table([                                  // elevation: light on the land, light on the clouds
    [-18, 0x43558a, 0x2a3866], [-8, 0x4a5488, 0x3c467a], [-2, 0x7c6474, 0xa87888], [2, 0xd09a7c, 0xffb894],
    [9, 0xffdcae, 0xffeacc], [25, 0xfff6e6, 0xffffff], [65, 0xffffff, 0xffffff]]);

  /* The mood of the year in six states, blended without a break; the last one leads back to the first.
     top, middle, low: sky with a high sun. light: colour of sunlight. dusk: horizon at sunrise and sunset. leaf: olives and cypresses.
     The other values run from 0 to 1. The paintings of the four seasons follow their own calendar, PAINTED. */
  var YEAR = [
    { day: 14, name: 'January', top: 0x5b94c4, middle: 0xa4c8e0, low: 0xdfeaf0, light: 0xeaf1ff, dusk: 0xf0a0a4, leaf: 0xdce2dc, haze: 0.35, mist: 0.45, flowers: 0, soft: 1 },
    { day: 73, name: 'March', top: 0x4590d2, middle: 0x8cc4ea, low: 0xd6ecf4, light: 0xf6f9ff, dusk: 0xf2a07e, leaf: 0xf0f6e8, haze: 0.3, mist: 0.2, flowers: 0.2, soft: 0.6 },
    { day: 129, name: 'May', top: 0x2f86d8, middle: 0x74bcf0, low: 0xcceaf6, light: 0xffffff, dusk: 0xf49a70, leaf: 0xffffff, haze: 0.28, mist: 0.05, flowers: 1, soft: 0.25 },
    { day: 200, name: 'July', top: 0x1e6cc6, middle: 0x5ca6e6, low: 0xd2e4e6, light: 0xfff6e0, dusk: 0xff8648, leaf: 0xf6f0de, haze: 0.6, mist: 0, flowers: 0, soft: 0 },
    { day: 252, name: 'September', top: 0x3a80c8, middle: 0x7eb6e2, low: 0xdee4dc, light: 0xfff0d6, dusk: 0xff8a4c, leaf: 0xf0e8d2, haze: 0.52, mist: 0.1, flowers: 0, soft: 0.25 },
    { day: 318, name: 'November', top: 0x5a92c2, middle: 0x9cc0d8, low: 0xe8e4d6, light: 0xffeed4, dusk: 0xf6925c, leaf: 0xe6e2d2, haze: 0.45, mist: 1, flowers: 0, soft: 0.75 }];
  YEAR.forEach(function (state) {
    jQuery.each(state, function (k, v) { if (v > 1000) state[k] = rgb(v); });
  });

  function season(day) {
    var i = 0, a, b, k, out = {};
    while (i < YEAR.length && YEAR[i].day <= day) i++;
    a = YEAR[(i + 5) % 6]; b = YEAR[i % 6];
    k = step(0, 1, ((day - a.day + 365) % 365) / ((b.day - a.day + 365) % 365));
    jQuery.each(a, function (n, v) { if (n !== 'name') out[n] = v.length ? mixC(v, b[n], k) : mix(v, b[n], k); });
    return out;
  }

  /* From one painting to the next: first and last day of each change */
  var PAINTED = [['winter', 'spring', 50, 122], ['spring', 'summer', 146, 188], ['summer', 'autumn', 250, 308], ['autumn', 'winter', 326, 360]];

  /* How much of each painting to show. The new one appears over the old one, which then leaves: the land never turns transparent */
  function paintings(day) {
    var out = { winter: 0, spring: 0, summer: 0, autumn: 0 };
    PAINTED.forEach(function (p, i) {
      var d = day < 50 ? day + 365 : day, end = i === 3 ? 415 : PAINTED[i + 1][2], k;
      if (d < p[2] || d >= end) return;
      k = clamp((d - p[2]) / (p[3] - p[2]), 0, 1);
      out[p[0]] = clamp((1 - k) / 0.15, 0, 1);
      out[p[1]] = step(0, 0.85, k);
    });
    return out;
  }
  var ORDER = ['winter', 'spring', 'summer', 'autumn'];

  /* Place in the pile: the incoming season lies on top, so winter moves from the bottom to the top while autumn is still there */
  function place(name, shown) {
    return name === 'winter' && shown.autumn > 0 ? 4 : ORDER.indexOf(name);
  }

  function stack(image, depth) {
    if (image.depth !== depth) image.setDepth(depth);  // only on a change, as it makes Phaser sort again
  }

  var GREY = [rgb(0x8f9dab), rgb(0xaab5bf), rgb(0xc4ccd1)];

  /* ------------------------------------------------------------------ textures */

  function canvas(scene, key, w, h, draw) {
    if (scene.textures.exists(key)) scene.textures.remove(key);
    var t = scene.textures.createCanvas(key, Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
    draw(t.getContext(), t.width, t.height);
    t.refresh();
    return t;
  }

  /* A painting at the size it has on screen: sharper and calmer than letting the graphics card shrink it */
  function paint(scene, key, name, w, h) {
    canvas(scene, key, w, h, function (c, cw, ch) {
      c.imageSmoothingQuality = 'high';
      c.drawImage(images[name], 0, 0, cw, ch);
    });
    return key;
  }

  function drawGlow(stops) {
    return function (c, w) {
      var g = c.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
      stops.forEach(function (s) { g.addColorStop(s[0], 'rgba(255,255,255,' + s[1] + ')'); });
      c.fillStyle = g;
      c.fillRect(0, 0, w, w);
    };
  }

  /* Few, small and dim: the village and the trains should be what one sees at night */
  function drawStars(rnd) {
    return function (c, w, h) {
      for (var i = 0; i < w * h / 5700; i++) {
        c.fillStyle = css(rnd() < 0.2 ? [255, 226, 190] : [225, 234, 255], 0.28 + 0.55 * Math.pow(rnd(), 2));
        c.beginPath();
        c.arc(rnd() * w, rnd() * h, (0.5 + 0.8 * Math.pow(rnd(), 4)) * h / 500, 0, 7);
        c.fill();
      }
      var fade = c.createLinearGradient(0, h * 0.35, 0, h * 0.92);          // the haze near the horizon hides them
      fade.addColorStop(0, 'rgba(0,0,0,0)'); fade.addColorStop(1, 'rgba(0,0,0,1)');
      c.globalCompositeOperation = 'destination-out';
      c.fillStyle = fade;
      c.fillRect(0, 0, w, h);
    };
  }

  /* ------------------------------------------------------------------ scene */

  var images = {}, scene = null;

  /* The foreground is a real plane in metres: X to the right (west), Y up, Z away from the viewer (south) */
  var EYE = 8, HORIZON = 0.6, FOCAL = 0.95, FIELD_END = 92;
  var TREES = [                                        // painting, X, Z, height
    ['olive-3', -37, 89, 6], ['olive-2', -52, 87, 6.5], ['oak', -21, 88, 8], ['olive-1', 17, 89, 6], ['olive-3', 62, 88, 6],
    ['cypress', 33, 88, 9.5], ['cypress', 36.2, 86, 10.5], ['cypress', 39.6, 88, 9],
    ['olive-2', -47, 66, 7], ['oak', 47, 64, 8.5], ['olive-3', -36, 47, 6.5], ['olive-1', 39, 45, 7.5], ['olive-1', -25, 31, 8.5], ['olive-2', 26, 30, 8]];

  /* Clouds in three layers. Each cloud grows out of shreds, drifts, breaks up again, and comes back elsewhere with another
     shape. Every painting has three stages: whole (0), broken (1) and shreds (2). */
  var CLOUDS = {                                       // width as a share of the height of the screen
    heap: { name: 'cloud-cumulus-1', width: 0.8 }, sheet: { name: 'cloud-layer-1', width: 1.25 }, tower: { name: 'cloud-1', width: 0.8 }, bank: { name: 'cloud-2', width: 0.95 },
    puff: { name: 'cloud-3', width: 0.5 }, strip: { name: 'cloud-4', width: 0.85 }, flock: { name: 'cloud-cumulus-2', width: 1.05 }, film: { name: 'cloud-layer-2', width: 1.5 },
    storm: { name: 'cloud-rain-1', width: 1.75 }, pall: { name: 'cloud-rain-2', width: 1.9 }, rain: { name: 'cloud-5', width: 1.4 } };
  var FULL = 0.65;                                     // a loss of 65 % of the output counts as a closed sky: even then some light gets through
  var MIDDLE = 26, LOW = 14;                           // number of clouds

  /* The wind of the year, added up hour by hour. Clouds depend on it alone, so every hour always has the same sky */
  var DRIFT = (function () {
    var sum = [1000];
    for (var h = 0; h < HOURS; h++) sum.push(sum[h] + 0.21 * mix(0.6, 1.8, WIND_SHARE[h]));
    return function (t) { var i = clamp(Math.floor(t), 0, HOURS - 1); return mix(sum[i], sum[i + 1], t - i); };
  })();

  function castCloud(S, o, life) {
    var rnd = random(o.number * 7919 + life * 104729 + 11), H = S.H, near, kinds, kind;
    if (o.low) {
      near = mix(0.45, 1, rnd());
      kinds = ['storm', 'pall', 'storm', 'pall', 'rain'];
    } else {
      near = Math.pow(rnd(), 1.25);
      kinds = o.need < 0.45 ? ['heap', 'flock', near < 0.4 ? 'strip' : 'puff', 'flock', 'heap'] : near < 0.4 ? ['sheet', 'film', 'strip', 'flock', 'heap'] : ['heap', 'bank', 'film', 'sheet', 'flock', 'tower'];
    }
    kind = kinds[Math.floor(rnd() * kinds.length)];
    o.life = life; o.near = near; o.name = CLOUDS[kind].name;
    o.full = kind === 'tower' ? 0.72 : o.low ? 1 : mix(0.62, 1, rnd());               // many never grow to the whole shape: more variety from the same painting
    o.width = H * CLOUDS[kind].width * mix(0.32, 1.2, near) * mix(0.85, 1.15, rnd());
    var im = images[o.name + '~0'];
    o.height = o.width * im.height / im.width * mix(0.72, 1.05, near) * mix(0.9, 1.1, rnd());     // far clouds look flatter
    o.place = (o.number * 0.618 + life * 0.277 + 0.16 * rnd()) % 1;
    o.pace = H * (o.low ? mix(0.03, 0.05, near) : mix(0.005, 0.03, near)) * mix(0.8, 1.2, rnd());
    o.lift = H * 0.012 * (rnd() - 0.3) * near;
    o.base = H * (o.low ? mix(0.4, 0.12, rnd()) : mix(0.475, 0.2, Math.pow(near, 0.8)) + 0.05 * (rnd() - 0.5) * near);
    o.flip = rnd() < 0.5;
    [o.inner, o.outer].forEach(function (p, n) { p.setFlipX(o.flip).setDepth((o.low ? 4.5 : 4) + near * 0.4 + n * 0.0005); });
  }

  /* How much of a painting covers a point, from a small copy of it */
  var covers = {};
  function coverAt(name, u, v) {
    if (u <= 0 || u >= 1 || v <= 0 || v >= 1) return 0;
    if (!covers[name]) {
      var c = jQuery('<canvas width="96" height="32">')[0].getContext('2d', { willReadFrequently: true });
      c.drawImage(images[name], 0, 0, 96, 32);
      covers[name] = c.getImageData(0, 0, 96, 32).data;
    }
    return covers[name][(Math.floor(v * 32) * 96 + Math.floor(u * 96)) * 4 + 3] / 255;
  }

  /* K: share of the sky that is closed. Returns how freely the sun shines through, 0 to 1 */
  function updateClouds(S, tone, haze, veil, storm, K, sx, sy, low) {
    var white = mixC(mixC([255, 255, 255], [196, 203, 213], veil), [142, 149, 162], storm), W = S.W, r = S.H * 0.022, points = [[0, 0], [-r, 0], [r, 0], [0, -r], [0, r]], free = [1, 1, 1, 1, 1], tints = [], i;
    var closed = step(0.62, 0.94, K), glow = mulC(tone, [255, 176, 120]);
    for (i = 0; i < 6; i++) tints.push(mixC(mulC(tone, white), haze, 0.5 * Math.pow(1 - i / 5, 1.6)));       // far clouds take the colour of the air
    S.clouds.forEach(function (o) {
      var age = S.wind / o.span + o.number * 0.382, life = Math.floor(age), k = age - life, g, stage, part, x, y, w, h;
      if (life !== o.life) castCloud(S, o, life);
      g = 3 * o.full * step(0, o.low ? 0.22 : 0.33, k) * step(1, o.low ? 0.78 : 0.67, k) * step(o.from - 0.05, o.from + 0.13, K);     // 0 nothing, 1 shreds, 2 broken, 3 whole
      stage = Math.min(2, Math.floor(g)); part = g - stage;
      o.outer.setVisible(g > 0.004); o.inner.setVisible(stage > 0);
      if (g <= 0.004) return;
      w = o.width * mix(0.93, 1.05, k); h = o.height * mix(0.9, 1.04, step(0, 0.5, k));
      x = o.place * (W + o.width) - o.width / 2 + (k - 0.5) * o.span * o.pace; y = o.base - o.lift * k;
      var strength = o.low ? 0.95 : 0.97 * (1 - 0.45 * closed), big = o.name + '~' + (2 - stage), small = o.name + '~' + (3 - stage);
      var tint = hex(mixC(tints[Math.floor(o.near * 5.99)], glow, 0.55 * low * (1 - veil) * step(0.55, 0.05, Math.abs(x - sx) / W)));     // near a low sun, clouds glow
      o.outer.setTexture(big).setAlpha(part * strength);
      if (stage > 0) o.inner.setTexture(small).setAlpha(strength);                                          // the smaller stage stays whole below the larger one
      [o.inner, o.outer].forEach(function (p) { p.setPosition(x, y).setDisplaySize(w, h).setTint(tint); });
      if (Math.abs(x - sx) < w / 2 + r) points.forEach(function (p, n) {
        var u = (sx + p[0] - x) / w + 0.5, v = (sy + p[1] - y) / h + 1;
        if (o.flip) u = 1 - u;
        free[n] *= 1 - strength * Math.max(part * coverAt(big, u, v), stage > 0 ? coverAt(small, u, v) : 0);
      });
    });
    S.ceiling.setAlpha(closed).setVisible(closed > 0).setTint(hex(mulC(tone, mixC([236, 240, 246], [176, 182, 192], storm))));
    S.ceiling.tilePositionX = -S.wind * S.H * 0.012 / S.ceiling.tileScaleX;
    S.veils.forEach(function (v, n) {                  // high ice clouds: slow and thin, hidden by the others
      var age = S.wind / 40 + n * 0.37, life = Math.floor(age), k = age - life, rnd = random(n * 331 + life * 977 + 5), w = S.H * mix(1, 1.6, rnd()), y = S.H * mix(0.1, 0.33, rnd()), x = rnd(), name = v.getData('name');
      v.setTexture(name).setPosition(x * W + (k - 0.5) * 0.16 * S.H, y).setDisplaySize(w, w * images[name].height / images[name].width * (n % 2 ? mix(0.6, 0.85, rnd()) : mix(0.8, 1.4, rnd()))).setFlipX(rnd() < 0.5)
        .setTint(hex(mixC(tone, glow, 0.6 * low))).setAlpha(0.34 * step(0, 0.3, k) * step(1, 0.7, k) * step(0.01, 0.09, K) * (1 - veil));
    });
    return (free[0] + free[1] + free[2] + free[3] + free[4]) / 5 * (1 - closed);
  }

  function draw() {
    var S = this, W = S.scale.width, H = S.scale.height, rnd = random(CONFIG.year), i, wide = Math.max(W, H * 1.78);
    S.W = W; S.H = H;
    S.breath = 0;

    S.skyTexture = canvas(S, 'sky', 4, 256, function () {});
    S.add.image(0, 0, 'sky').setOrigin(0).setDisplaySize(W, H * 0.72).setDepth(0);

    canvas(S, 'stars', Math.max(1024, W), H * 0.62, drawStars(rnd));
    S.stars = S.add.tileSprite(0, 0, W, Math.ceil(H * 0.62), 'stars').setOrigin(0).setDepth(1);
    canvas(S, 'spark', 64, 64, drawGlow([[0, 1], [0.12, 0.9], [0.3, 0.15], [1, 0]]));
    S.sparks = [];
    for (i = 0; i < 7; i++) {
      S.sparks.push(S.add.image((i + rnd()) / 7 * W, (0.04 + 0.3 * rnd()) * H, 'spark').setDepth(1).setScale(H * (0.12 + 0.12 * rnd()) / 900).setData('phase', rnd() * 7));
    }

    canvas(S, 'glow', 512, 512, drawGlow([[0, 1], [0.1, 0.62], [0.25, 0.28], [0.5, 0.09], [1, 0]]));
    canvas(S, 'disc', 256, 256, drawGlow([[0, 1], [0.93, 1], [0.98, 0.35], [1, 0]]));
    S.dawn = S.add.image(0, H * 0.54, 'glow').setDepth(2).setBlendMode(Phaser.BlendModes.ADD).setDisplaySize(W * 1.5, H * 0.85);
    S.ember = S.add.image(W / 2, H * 0.62, 'glow').setDepth(2).setBlendMode(Phaser.BlendModes.ADD).setDisplaySize(W * 2.2, H * 0.62).setTint(0xffa870);
    S.halo = S.add.image(0, 0, 'glow').setDepth(3).setBlendMode(Phaser.BlendModes.ADD).setDisplaySize(H * 0.95, H * 0.95);
    S.disc = S.add.image(0, 0, 'disc').setDepth(3).setDisplaySize(H * 0.07, H * 0.07);

    jQuery.each(CLOUDS, function (kind, k) {
      var w = Math.min(1100, H * k.width * 1.2), im = images[k.name + '~0'];
      for (i = 0; i < 3; i++) paint(S, k.name + '~' + i, k.name + '~' + i, w, w * im.height / im.width);
    });
    ['veil-1', 'veil-2'].forEach(function (n) { paint(S, n, n, images[n].width, images[n].height); });
    paint(S, 'ceiling', 'ceiling', images.ceiling.width, images.ceiling.height);
    S.ceiling = S.add.tileSprite(0, 0, W, H * 0.6, 'ceiling').setOrigin(0).setDepth(3.8);
    S.ceiling.setTileScale(H * 1.9 / images.ceiling.width, H * 0.6 / images.ceiling.height);
    S.flare = S.add.image(0, 0, 'glow').setBlendMode(Phaser.BlendModes.ADD).setDepth(4.95).setDisplaySize(H * 0.55, H * 0.55);      // light that soaks through the cloud in front of the sun
    S.clouds = []; S.veils = []; S.clear = null;
    for (i = 0; i < MIDDLE + LOW; i++) {
      var low = i >= MIDDLE, need = low ? (i - MIDDLE) / (LOW - 1) : i / (MIDDLE - 1);
      S.clouds.push({ inner: S.add.image(0, 0, 'cloud-1~0').setOrigin(0.5, 1), outer: S.add.image(0, 0, 'cloud-1~0').setOrigin(0.5, 1), number: i, low: low, need: need,
        from: low ? mix(0.5, 0.84, need) : mix(0.13, 0.62, need), span: (low ? 12 : 15) * (0.8 + 0.5 * (i * 0.618 % 1)), life: null });
    }
    for (i = 0; i < 4; i++) S.veils.push(S.add.image(0, 0, 'veil-1').setDepth(3.5).setData('name', 'veil-' + (i % 2 + 1)));

    /* landscape: four paintings of each layer, one over the other */
    var edge = Math.floor(H * (HORIZON + FOCAL * EYE / FIELD_END)) - 3;
    S.land = [];
    [{ name: 'mountains', y: H * 0.462, h: wide * 348 / 2172 * Math.min(1, H * 1.78 / wide), depth: 5 }, { name: 'hills-near', y: H * 0.6, h: H * 0.303, depth: 7 }, { name: 'field', y: edge, h: H - edge, depth: 9 }].forEach(function (layer) {
      ORDER.forEach(function (s, n) {
        var key = paint(S, layer.name + '-' + s, layer.name + '-' + s, wide, layer.h);
        S.land.push({ depth: layer.depth, season: s, image: S.add.image(W / 2, layer.y, key).setOrigin(0.5, 0).setDepth(layer.depth + n * 0.01) });
      });
    });

    /* air between the mountains and the near hills */
    canvas(S, 'air', 4, 256, function (c) {
      var g = c.createLinearGradient(0, 0, 0, 256);
      [[0, 0], [0.45, 0.55], [0.75, 1], [1, 1]].forEach(function (p) { g.addColorStop(p[0], 'rgba(255,255,255,' + p[1] + ')'); });
      c.fillStyle = g;
      c.fillRect(0, 0, 4, 256);
    });
    S.air = S.add.image(0, H * 0.42, 'air').setOrigin(0).setDisplaySize(W, H * 0.3).setDepth(6);

    paint(S, 'mist', 'mist', H * 1.6, H * 0.18);
    S.mist = [];
    for (i = 0; i < 8; i++) {
      S.mist.push({
        image: S.add.image(0, H * (0.6 + 0.013 * i), 'mist').setDepth(i < 4 ? 6.5 : 9.5).setDisplaySize(H * (1.2 + 0.7 * rnd()), H * (0.1 + 0.07 * rnd())).setFlipX(i % 2 === 1),
        start: (i * 0.618) % 1, pace: 0.0015 + 0.002 * rnd(), strength: 0.6 + 0.4 * rnd()
      });
    }

    buildHilltops(S, wide);

    /* shadows are drawn small, which softens them, and laid on the field */
    S.shadeTop = edge;
    S.shadeScale = 0.4;
    S.shadeTexture = canvas(S, 'shade', W * S.shadeScale, (H - edge) * S.shadeScale, function () {});
    S.shade = S.add.image(0, edge, 'shade').setOrigin(0).setDisplaySize(W, H - edge).setDepth(10);

    var hidden = [S.village.x, S.village.x + S.village.width];
    S.trees = TREES.filter(function (t) {              // on narrow screens, no distant tree in front of the village
      var x = at(S, t[1], 0, t[2])[0];
      return W / H > 1.6 || t[2] < 80 || x < hidden[0] || x > hidden[1];
    }).map(function (t, n) {
      var q = at(S, t[1], 0, t[2]), oak = t[0] === 'oak', first = images[oak ? 'oak-summer' : t[0]], h = t[3] * q[2], w = h * first.width / first.height;
      var tree = { kind: t[0], x: t[1], z: t[2], tall: t[3], wide: t[3] * first.width / first.height, depth: 11 + (100 - t[2]) / 100, turn: rnd() * 7, paintings: [] };
      (oak ? ORDER : ['']).forEach(function (s, m) {
        var name = oak ? 'oak-' + s : t[0], key = paint(S, 'tree' + n + s, name, w, h);
        tree.paintings.push({ season: s, name: name, image: S.add.image(q[0], q[1] + h * 0.015, key).setOrigin(0.5, 1).setDepth(11 + (100 - t[2]) / 100 + m * 0.001) });
      });
      return tree;
    });

    /* grass and flowers along the lower edge */
    S.plants = [];
    var sizes = { grass: 2, poppy: 0.95, daisy: 0.85, bugloss: 1.15 };
    ['grass-green', 'grass-dry', 'poppy', 'daisy', 'bugloss'].forEach(function (n) {
      var h = sizes[n.split('-')[0]] * FOCAL * H / 19;
      paint(S, n, n, h * images[n].width / images[n].height, h);
    });
    for (i = 0; i < 46; i++) {
      var kind = i < 18 ? 'grass' : ['poppy', 'daisy', 'bugloss'][i % 3], z = 19 + 6 * rnd(), x = (i % 2 ? 1 : -1) * (6.5 + rnd() * Math.max(2, W / H * 0.52 * z / FOCAL - 6)), o = at(S, x, 0, z), size = 19 / z * mix(0.75, 1.1, rnd());
      (kind === 'grass' ? ['grass-green', 'grass-dry'] : [kind]).forEach(function (n) {
        S.plants.push({ kind: n, turn: x * 0.35 + i, rank: rnd(), image: S.add.image(o[0], o[1], n).setOrigin(0.5, 1).setScale(size).setDepth(14 + (30 - z) / 100) });
      });
    }
    scene = S;
    S.game.canvas.setAttribute('aria-hidden', 'true');
  }

  /* ------------------------------------------------------------------ turbines and village */

  var TURNS_PER_SECOND = 2;                            // at the highest available wind power of the year; does not depend on the playback speed
  var PEAK_WIND = Math.max.apply(null, WIND);
  var TURBINES = [[0.082, 0.195], [0.257, 0.215], [0.425, 0.18]], ROTOR = 0.4;   // distance from the left edge and height, in units; blade length as a share of the height
  var BLINK = 2.4;                                     // seconds from one flash of the turbines to the next
  var AMBER = 0xffc062;                                // window light

  /* Height of the near hills on the screen, highest point between two places */
  function hilltop(S, wide, from, to) {
    var img = images['hills-near-spring'], c = jQuery('<canvas>')[0], w = 400, h = 200, g, data, x, y, top = h;
    c.width = w; c.height = h;
    g = c.getContext('2d');
    g.drawImage(img, 0, 0, w, h);
    data = g.getImageData(0, 0, w, h).data;
    for (x = Math.floor(clamp(((from - S.W / 2) / wide + 0.5) * w, 0, w - 1)); x <= clamp(((to - S.W / 2) / wide + 0.5) * w, 0, w - 1); x++) {
      for (y = 0; y < top; y++) if (data[(y * w + x) * 4 + 3] > 128) top = y;
    }
    return S.H * (0.6 + 0.303 * top / h);
  }

  /* ------------------------------------------------------------------ viaduct and trains */

  var DECK = 0.6045, TRAIN = 0.1955, WIRE = 0.1027, BALLAST = 0xb09c80;       // height of the tracks; length of a train; height of the wires above the tracks, in train lengths
  var MOST = 10, PACE = 0.3;                           // the most trains at a time; their speed, always the same, in screen widths per second

  function buildRailway(S, wide) {
    var W = S.W, H = S.H, unit = H * clamp(W / H / 1.6, 0.42, 1), y = DECK * H;
    var part = Math.round(6 * Math.max(0.045 * unit, 0.038 * H)), high = part * images.viaduct.height / images.viaduct.width;
    var long = TRAIN * unit, tall = long * images.train.height / images.train.width, line = Math.max(1, H / 1000), i;
    var gap = Math.max(2, 0.0055 * H), wire = WIRE * long + gap;      // the track of the trains to the left lies a little further back

    canvas(S, 'viaduct-long', W, high, function (c, w, h) {
      c.imageSmoothingQuality = 'high';
      for (i = 0; i < w; i += part) c.drawImage(images.viaduct, i, 0, part, h);
    });
    canvas(S, 'wire', W, wire + line, function (c, w, h) {
      c.fillStyle = '#59606b';
      [0, gap].forEach(function (d) { c.fillRect(0, 2 * line + d, w, line * 0.8); });
      for (i = part / 6; i < w; i += part / 2) { c.fillRect(i, 0, line * 1.6, h); c.fillRect(i, line * 0.6, part / 24, line); }
    });
    paint(S, 'train', 'train', long, tall);
    paint(S, 'train-lights', 'train-lights', long, tall);
    S.railway = [S.add.image(0, y, 'viaduct-long').setOrigin(0).setDepth(6.6), S.add.image(0, y, 'wire').setOrigin(0, 1).setDepth(6.61).setAlpha(0.75)];
    S.bed = S.add.rectangle(0, y - gap, W, gap + 1, BALLAST).setOrigin(0).setDepth(6.605);
    S.train = { long: long / W, tall: tall, gap: gap };
    S.trains = [];
    for (i = 0; i < MOST + 4; i++) {
      S.trains.push({
        on: false, body: S.add.image(0, 0, 'train').setOrigin(0.5, 1), lamps: S.add.image(0, 0, 'train-lights').setOrigin(0.5, 1),
        beam: S.add.image(0, 0, 'glow').setBlendMode(Phaser.BlendModes.ADD).setTint(0xffe2a0).setDisplaySize(tall * 3.4, tall * 3.4).setDepth(6.66)
      });
    }
    S.last = null; S.turn = 1;
  }

  /* dir: 1 to the right, -1 to the left. x: how far the front of the train has come, 0 at the edge of the screen */
  function depart(S, dir, x) {
    var t = S.trains.filter(function (t) { return !t.on; })[0];
    if (!t) return;
    t.on = true; t.dir = dir; t.x = x;
    t.body.setDepth(dir < 0 ? 6.62 : 6.63); t.lamps.setDepth(dir < 0 ? 6.621 : 6.631);
  }

  /* Only the number of trains follows the demand: none in the lowest 20 % of its range, MOST in the highest 20 %, in proportion
     between. These limits are a convention of the picture, to make quiet nights and busy hours stand out. */
  var QUIET = 0.2, BUSY = 0.8;
  function trainsAt(t) { return MOST * clamp((between(DEMAND_SHARE, clamp(t, 0, HOURS)) - QUIET) / (BUSY - QUIET), 0, 1); }

  function updateRailway(S, light, dark, dt) {
    var W = S.W, long = S.train.long, way = 1 + long, hours = clock.playing ? clock.speed * HOURS_PER_SECOND : 0, tint = hex(light), lamp = hex(mixC(rgb(0xffdc8a), rgb(0xffc860), dark));
    var goal = Math.round(trainsAt(clock.t + 0.1 * way / PACE * hours));     // looks slightly ahead, as a train takes time to cross
    if (S.last === null || Math.abs(clock.t - S.last) > 3 + dt * hours) {       // another hour chosen: fill the line at once
      S.trains.forEach(function (t) { t.on = false; });
      for (var i = 0; i < goal; i++) depart(S, i % 2 ? -1 : 1, (i + 0.5 + 0.3 * Math.sin(i * 2.4)) / goal * way);
    }
    S.last = clock.t;
    var running = S.trains.filter(function (t) { return t.on; });
    if (running.length < goal) {                       // too few trains: one departs, as soon as a track is free
      var dir = [S.turn, -S.turn].filter(function (d) { return running.every(function (t) { return t.dir !== d || t.x > long * 1.15; }); })[0];
      if (dir) { depart(S, dir, 0); S.turn = -dir; }
    }
    S.trains.forEach(function (t) {
      if (t.on) { t.x += dt * PACE; t.on = t.x < way; }
      [t.body, t.lamps, t.beam].forEach(function (o) { o.setVisible(t.on); });
      if (!t.on) return;
      var x = t.x - long / 2, front = t.x, y = DECK * S.H + 1 - (t.dir < 0 ? S.train.gap : 0);
      if (t.dir < 0) { x = 1 - x; front = 1 - front; }
      t.body.setPosition(x * W, y).setTint(tint);
      t.lamps.setPosition(x * W, y).setTint(lamp).setAlpha(dark);
      t.beam.setPosition(front * W, y - S.train.tall * 0.2).setAlpha(0.6 * dark);
    });
    S.railway.forEach(function (o) { o.setTint(tint); });
    S.bed.setFillStyle(hex(mulC(rgb(BALLAST), light)));
  }

  /* Light in the windows, 0 to 1, the same in all of them. It follows the light outside and the habits of a village: an illustration, not data */
  var HOME = [[0, 0.3], [2, 0.1], [5, 0.1], [6.5, 0.35], [9, 0.35], [15, 0.6], [18, 0.7], [20, 0.85], [21, 1], [22.5, 1], [24, 0.3]];    // hour of the day, after dark
  function homeLight(el) {
    var t = Math.max(0, clock.t - 0.499), h = modelTime(Math.floor(t)).getUTCHours() + t % 1, i = 1;
    while (HOME[i][0] < h) i++;
    return step(4, -5, el) * mix(HOME[i - 1][1], HOME[i][1], step(HOME[i - 1][0], HOME[i][0], h));
  }

  function buildHilltops(S, wide) {
    buildRailway(S, wide);
    var W = S.W, H = S.H, unit = H * clamp(W / H / 1.6, 0.42, 1);   // smaller on narrow screens

    S.turbines = TURBINES.map(function (t, n) {
      var x = t[0] * unit, h = t[1] * unit, foot = hilltop(S, wide, x - 0.01 * H, x + 0.01 * H) + 0.02 * H, d = 2 * ROTOR * h;
      paint(S, 'tower' + n, 'tower', h * images.tower.width / images.tower.height, h);
      paint(S, 'rotor' + n, 'rotor', d / 0.96, d / 0.96);
      return {
        tower: S.add.image(x, foot, 'tower' + n).setOrigin(0.5, 1).setDepth(6.7),
        rotor: S.add.image(x, foot - h * 0.977, 'rotor' + n).setDepth(6.71).setRotation(0.3 + 0.8 * n),
        lamp: S.add.image(x, foot - h * 0.977, 'disc').setDepth(6.72).setDisplaySize(h * 0.034, h * 0.034).setTint(0xff2a1c),
        shine: S.add.image(x, foot - h * 0.977, 'glow').setDepth(6.73).setBlendMode(Phaser.BlendModes.ADD).setDisplaySize(h * 0.34, h * 0.34).setTint(0xff3020)
      };
    });

    var w = 0.33 * unit, h = w * images.village.height / images.village.width, left = Math.min(0.738 * W, W - w - 0.02 * W), top = hilltop(S, wide, left, left + w) + 0.027 * unit - h;
    ['village', 'village-winter', 'village-lights', 'village-glow'].forEach(function (n) { paint(S, n, n, w, h); });
    S.village = S.add.image(left, top, 'village').setOrigin(0).setDepth(6.8);
    S.villageWinter = S.add.image(left, top, 'village-winter').setOrigin(0).setDepth(6.81);
    S.windows = S.add.image(left, top, 'village-lights').setOrigin(0).setDepth(6.82).setTint(AMBER);
    S.windowGlow = S.add.image(left, top, 'village-glow').setOrigin(0).setDepth(6.83).setBlendMode(Phaser.BlendModes.ADD).setTint(0xffa048);
  }

  function updateHilltops(S, light, el, veil, shown, dt) {
    var dark = Math.max(step(6, -6, el), 0.35 * veil), wind = WIND[hourIndex()], home = homeLight(el);
    updateRailway(S, light, dark, dt);

    /* a little brighter than the land at night, or the blades would be lost against the sky */
    var white = hex(light.map(function (v) { return Math.min(255, v * (1 + 0.2 * step(2, -8, el))); }));
    // Follow available wind power for this hour, including after a timeline jump.
    var turns = PEAK_WIND > 0 ? Math.max(0, wind) / PEAK_WIND * TURNS_PER_SECOND : 0;
    var beat = S.breath % BLINK / BLINK, red = step(0, 0.12, beat) * step(0.5, 0.36, beat);       // warning lights: all together, in real time at any speed
    S.turbines.forEach(function (t) {
      t.lamp.setAlpha(red);
      t.shine.setAlpha(red * mix(0.3, 0.9, dark));
      t.tower.setTint(white);
      t.rotor.setTint(white).setRotation(t.rotor.rotation + dt * turns * 2 * Math.PI);
    });

    S.village.setTint(hex(light));
    S.villageWinter.setTint(hex(light)).setAlpha(shown.winter * (1 - shown.spring));
    S.windows.setAlpha(home);
    S.windowGlow.setAlpha(0.3 * home * dark);
  }

  function at(S, x, y, z) {                            // metres to pixels; third value: pixels per metre
    var s = FOCAL * S.H / z;
    return [S.W / 2 + x * s, HORIZON * S.H + (EYE - y) * s, s];
  }

  function update() {
    var S = this, now = performance.now(), dt = Math.min(now - (S.before || now), 500) / 1000;   // real time, so that slow computers keep the speed
    S.before = now;
    if (clock.playing && !dragging) {
      clock.t += dt * clock.speed * HOURS_PER_SECOND;
      if (clock.t >= HOURS) { clock.t = HOURS; setPlaying(false); }
      showTime(true);
    } else {                                           // at rest, show the middle of the hour: there the clouds follow exactly the value of that hour
      clock.t += (hourIndex() + 0.5 - clock.t) * (1 - Math.exp(-dt / 0.15));
    }
    S.breath += dt;
    showClock();
    S.wind = DRIFT(clock.t);

    var s = sun(clock.t), day = clock.t / 24 % 365, el = s.elevation, year = season(day), shown = paintings(day);
    var C = between(CLOUD, clock.t) * mix(0.3, 1, step(-9, 2, el)), K = clamp(C / FULL, 0, 1), veil = step(0.28, 0.9, K), storm = step(0.7, 1, K);   // fewer clouds at night, when nothing is known

    /* sky */
    var grey = 0.88 * veil, high = step(4, 24, el), c = S.skyTexture.getContext(), ramp = c.createLinearGradient(0, 0, 0, 256), tone = LIGHT(el, 2), sky = [], i;
    for (i = 0; i < 3; i++) {
      var clear = mixC(SKY(el, i + 1), [year.top, year.middle, year.low][i], high);
      if (i === 2) clear = mixC(clear, year.dusk, 0.6 * step(-7, -1, el) * step(9, 1, el));
      sky.push(mixC(clear, mulC(GREY[i], mulC(tone, mixC([228, 232, 238], [168, 176, 190], storm))), grey));
    }
    ramp.addColorStop(0, css(sky[0])); ramp.addColorStop(0.45, css(sky[1])); ramp.addColorStop(0.76, css(sky[2])); ramp.addColorStop(1, css(sky[2]));
    c.fillStyle = ramp;
    c.fillRect(0, 0, 4, 256);
    S.skyTexture.refresh();

    var night = step(-5, -13, el) * (1 - 0.85 * veil);
    S.stars.setAlpha(night).tilePositionX = -(clock.t / 24) * S.W * 0.6;
    S.sparks.forEach(function (p) { p.setAlpha(night * (0.55 + 0.07 * Math.sin(S.breath * 0.8 + p.getData('phase')))); });

    S.ember.setAlpha(0.34 * step(-5, -13, el) * (1 - 0.5 * veil));          // a faint warm glow above the horizon

    /* sun: left is east */
    var sx = S.W * (0.5 + s.west / 250), sy = S.H * (0.56 - 0.43 * el / 73), low = step(16, 0, el);
    var warm = mixC(mulC(rgb(0xffe9b0), year.light), rgb(0xff8a3c), low);
    S.disc.setPosition(sx, sy).setTint(hex(mixC(rgb(0xfffdf0), rgb(0xffb35e), low))).setAlpha(1 - step(0.62, 0.86, K));   // under heavy cloud only a bright spot is left
    S.halo.setPosition(sx, sy).setTint(hex(warm)).setAlpha(0.42 * step(-8, 2, el) * (1 - 0.72 * veil) * mix(0.15, 1, S.clear === null ? 1 : S.clear));
    S.dawn.setX(sx).setTint(hex(mixC(year.dusk, rgb(0xff6a2c), 0.4))).setAlpha(0.42 * step(-13, -1, el) * step(14, 0, el) * (1 - 0.8 * veil));

    var free = updateClouds(S, tone, sky[2], veil, storm, K, sx, sy, low);
    S.clear = S.clear === null ? free : S.clear + (free - S.clear) * (1 - Math.exp(-dt / 0.2));
    S.flare.setPosition(sx, sy).setTint(hex(warm)).setAlpha(1.1 * S.clear * (1 - S.clear) * step(-3, 4, el) * (1 - storm));

    /* land: the paintings have neutral light, the hour colours them */
    var light = mulC(mulC(LIGHT(el, 1), mixC([255, 255, 255], year.light, step(-4, 10, el))), mixC(mixC([255, 255, 255], [176, 186, 198], veil), [122, 131, 146], storm));
    light = mulC(light, mixC([222, 226, 234], [255, 255, 255], Math.max(S.clear, veil, step(6, -2, el))));          // the land darkens a little when a cloud covers the sun
    var haze = mixC(sky[2], sky[1], 0.35), tint = hex(light);
    S.land.forEach(function (o) {
      o.image.setTint(tint).setAlpha(shown[o.season]).setVisible(shown[o.season] > 0);
      stack(o.image, o.depth + place(o.season, shown) * 0.01);
    });
    S.air.setTint(hex(haze)).setAlpha(year.haze * (0.8 + 0.4 * veil));

    updateHilltops(S, light, el, veil, shown, dt);

    /* mist: before and after sunrise, on some mornings */
    var often = random(Math.floor(day) * 7919 + 5)(), morning = s.west < 0 ? step(-16, -3, el) * step(19, 6, el) : 0;
    var mist = morning * step(0.6 * year.mist, 0.6 * year.mist - 0.2, often);
    S.mist.forEach(function (o) {
      o.image.setX(((o.start + S.wind * o.pace) % 1 * 1.6 - 0.3) * S.W).setTint(hex(mixC(light, haze, 0.5))).setAlpha(0.8 * o.strength * mist);
    });

    /* plants, in calm spells and breezes */
    var gust = 0.35 + 0.65 * step(0, 1.4, Math.sin(S.breath * 0.31) + Math.sin(S.breath * 0.19 + 1)), leaf = hex(mulC(year.leaf, light));
    var foliage = jQuery.extend({}, shown, { autumn: Math.min(shown.autumn, step(1, 0.1, shown.winter)) });   // bare branches cannot cover leaves: let them thin out
    S.trees.forEach(function (t) {
      t.paintings.forEach(function (p) {
        var a = p.season ? foliage[p.season] : 1;
        if (p.season) stack(p.image, t.depth + place(p.season, shown) * 0.001);
        p.image.setTint(p.season ? tint : leaf).setAlpha(a).setVisible(a > 0).setRotation(0.005 * gust * Math.sin(S.breath * 1.3 + t.turn));
      });
    });
    var green = clamp(shown.spring * (1 - shown.summer), 0, 1);
    S.plants.forEach(function (p) {
      var a = p.kind === 'grass-green' ? step(0, 0.5, green) : p.kind === 'grass-dry' ? step(1, 0.5, green) : step(p.rank * 0.85, p.rank * 0.85 + 0.15, year.flowers);
      p.image.setTint(tint).setAlpha(a).setVisible(a > 0).setRotation(0.07 * gust * Math.sin(S.breath * 1.5 + p.turn));
    });

    shadows(S, s, mix(0.5, 0.36, year.soft) * step(1.5, 13, el) * (1 - 0.9 * veil) * mix(0.25, 1, S.clear), foliage);
  }

  /* Each tree throws the shadow of its own outline, as if it always faced the sun */
  function shadows(S, s, strength, shown) {
    S.shade.setAlpha(strength).setVisible(strength > 0.01);
    if (strength <= 0.01) return;
    var c = S.shadeTexture.getContext(), k = S.shadeScale, flat = Math.sqrt(s.east * s.east + s.north * s.north), dx = s.east / flat, dz = s.north / flat, reach = flat / Math.max(s.up, 0.3);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, S.shadeTexture.width, S.shadeTexture.height);
    S.trees.forEach(function (t) {
      var foot = at(S, t.x, 0, t.z), tip = at(S, t.x + dx * reach * t.tall, 0, Math.max(12, t.z + dz * reach * t.tall));
      var a = at(S, t.x - dz * t.wide / 2, 0, t.z + dx * t.wide / 2), b = at(S, t.x + dz * t.wide / 2, 0, t.z - dx * t.wide / 2);
      t.paintings.forEach(function (p) {
        var img = outlines[p.name], much = p.season ? shown[p.season] : 1;
        if (!much) return;
        c.globalAlpha = much;
        c.setTransform(k * (b[0] - a[0]) / img.width, k * (b[1] - a[1]) / img.width, k * (foot[0] - tip[0]) / img.height, k * (foot[1] - tip[1]) / img.height,
          k * (tip[0] - (b[0] - a[0]) / 2), k * (tip[1] - (b[1] - a[1]) / 2 - S.shadeTop));
        c.drawImage(img, 0, 0);
      });
    });
    S.shadeTexture.refresh();
  }

  /* ------------------------------------------------------------------ page */

  var shown = -1, displayed = -1, slider = null, dragging = false;

  function showTime(moveSlider) {
    showClock();
    var h = hourIndex();
    if (h === shown) return;
    shown = h;
    if (moveSlider && !dragging) slider.set(h + 1, false);
  }

  /* Both runs serve all consumer demand. Weight by that demand, excluding battery charging. */
  var AVERAGE = (function () {
    var year = [], month = [], yearCost = 0, yearMWh = 0, monthCost = 0, monthMWh = 0;
    PRICE.forEach(function (price, h) {
      var date = modelTime(h);
      if (date.getUTCDate() === 1 && date.getUTCHours() === 0) {
        monthCost = monthMWh = 0;
      }
      var energy = DEMAND[h], cost = price * energy;
      yearCost += cost;
      monthCost += cost;
      yearMWh += energy;
      monthMWh += energy;
      year.push(yearCost / yearMWh);
      month.push(monthCost / monthMWh);
    });
    return { year: year, month: month };
  }());

  /* Date, time and prices in the table. An hourly value belongs to the middle of its hour and carries the name of its start:
     so the displayed time is half an hour behind the scene */
  function showClock() {
    var h = Math.floor(Math.max(0, clock.t - 0.499)), d;
    if (h === displayed) return;
    displayed = h;
    jQuery(document).trigger('hour', h);               // for the merit order, which also writes the technology in the table: 0 to 8759
    d = modelTime(h);
    jQuery('#months button').removeClass('now').eq(d.getUTCMonth()).addClass('now');
    jQuery('#date').text(d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()].slice(0, 3).toUpperCase());
    jQuery('#time').text(('0' + d.getUTCHours()).slice(-2) + ':00');
    jQuery('#year').text(displayYear);
    jQuery('#price-year').text(AVERAGE.year[h].toFixed(0));
    jQuery('#price-month').text(AVERAGE.month[h].toFixed(0));
    jQuery('#price-hour').text(PRICE[h].toFixed(0));
    jQuery('#now').attr('aria-label', d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + displayYear + ', ' + d.getUTCHours() + ':00. Marginal price in ' + CONFIG.currency + ' per megawatt-hour: ' +
      PRICE[h].toFixed(0) + ' this hour, ' + AVERAGE.month[h].toFixed(0) + ' on average this month so far, ' + AVERAGE.year[h].toFixed(0) + ' this year so far. Technology that sets the price: ' + jQuery('#technology').text().replace('–', 'no single technology identified'));
  }

  function setupDisplay() {
    jQuery('#scene').attr('aria-label', 'Animated landscape in ' + CONFIG.country + ', looking south, with wind turbines and a village');
    jQuery('.price-unit').text(CONFIG.currency + '/MWh');
  }

  function setPlaying(on) {
    if (on && hourIndex() === HOURS - 1) clock.t = 0;  // after the last hour, start again
    clock.playing = on;
    jQuery('#play').toggleClass('playing', on).attr({ 'aria-label': on ? 'Pause' : 'Play', title: (on ? 'Pause' : 'Play') + ' (space bar)' });
  }

  function setSpeed(x) {
    clock.speed = x;
    jQuery('.speeds button').each(function () { jQuery(this).attr('aria-pressed', String(+jQuery(this).data('speed') === x)); });
  }

  function goTo(hour, moveSlider) {                    // 1 to 8760
    clock.t = clamp(Math.round(hour), 1, HOURS) - 0.5;
    showTime(moveSlider);
  }

  /* The same time of day on another day: without this, day and night would flicker while the slider moves */
  function sameTime(day) {                             // day: 0 to 364
    var h = 24 * clamp(day, 0, 364) + modelTime(hourIndex()).getUTCHours();
    return h + 1;
  }

  function today() { return dayOfYear(modelTime(hourIndex())); }

  function dayName(day) { var d = new Date(Date.UTC(CONFIG.year, 0, 1 + day)); return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()].slice(0, 3); }

  function firstDay(month) { return dayOfYear(Date.UTC(CONFIG.year, month, 1)); }

  function buildControls() {
    slider = noUiSlider.create(jQuery('#timeline')[0], {
      start: 1, step: 1, connect: 'lower', range: { min: 1, max: HOURS }, behaviour: 'snap', animate: false, keyboardSupport: false,
      handleAttributes: [{ 'aria-label': 'Day and hour of the year', tabindex: 0 }],
      ariaFormat: { to: function () { return jQuery('#now').attr('aria-label') || ''; } },
      format: { to: function (v) { return Math.round(v); }, from: Number }
    });
    slider.on('start', function () { dragging = true; });          // the clock waits while the handle is held
    slider.on('slide', function (v) { goTo(sameTime(Math.floor((v[0] - 1) / 24)), false); jQuery('#tip').text(dayName(today())); });
    slider.on('end', function () { dragging = false; slider.set(hourIndex() + 1, false); jQuery('#tip').prop('hidden', true); });

    MONTHS.forEach(function (m, i) {
      var from = firstDay(i), days = firstDay(i + 1) - from;
      jQuery('<button type="button">').text(m.slice(0, 3)).attr({ title: 'Go to 1 ' + m, 'aria-label': 'Go to 1 ' + m }).css({ left: 100 * from / 365 + '%', width: 100 * days / 365 + '%' })
        .on('click', function () { goTo(sameTime(from), true); }).appendTo('#months');
    });

    /* the day under the pointer */
    jQuery('#timeline').on('pointerleave', function () { if (!dragging) jQuery('#tip').prop('hidden', true); });
    jQuery(document).on('pointermove pointerdown', function (e) {
      if (!dragging && !jQuery(e.target).closest('#timeline').length) return;
      var box = jQuery('#timeline')[0].getBoundingClientRect(), x = clamp((e.clientX - box.left) / box.width, 0, 1);
      jQuery('#tip').text(dayName(dragging ? today() : Math.min(364, Math.floor(x * 365)))).css('left', jQuery('#timeline').position().left + x * box.width).prop('hidden', false);
    });

    jQuery('#play').on('click', function () { setPlaying(!clock.playing); });
    jQuery('#rewind').on('click', function () { setPlaying(false); goTo(1, true); });
    jQuery('.speeds').on('click', 'button', function () { setSpeed(+jQuery(this).data('speed')); });
    jQuery('.controls').on('click', 'button', function (e) { if (e.detail) this.blur(); });          // after a mouse click, the space bar plays and pauses again

    /* Keys work anywhere on the page. Arrows: start of the previous or next month, with Shift one hour. Page Up and Down: one day */
    jQuery(document).on('keydown', function (e) {
      if (splash.open) return;
      var way = { ArrowLeft: -1, ArrowRight: 1, PageUp: -1, PageDown: 1 }[e.key], h = hourIndex() + 1, month = modelTime(hourIndex()).getUTCMonth();
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === ' ') { if (jQuery(e.target).is('button, input')) return; setPlaying(!clock.playing); }
      else if (e.key === 'Home') goTo(1, true);
      else if (e.key === 'End') goTo(HOURS, true);
      else if (!way) return;
      else if (e.key.slice(0, 4) === 'Page') goTo(sameTime(today() + way), true);
      else if (e.shiftKey) { setPlaying(false); goTo(h + way, true); }          // to look at single hours, the clock stops
      else if (month + way < 12) goTo(sameTime(firstDay(Math.max(0, month + way))), true);
      e.preventDefault();
    });
  }

  /* The paintings come from assets/art.js: a page opened from a folder may not load picture files into WebGL */
  var outlines = {};

  function loadPaintings() {
    return jQuery.when.apply(jQuery, jQuery.map(window.ART, function (data, name) {
      var done = jQuery.Deferred(), img = new Image();
      img.onload = function () {
        images[name] = img;
        if (/^(olive|oak|cypress)/.test(name)) {       // dark outline, for the shadow
          var o = jQuery('<canvas>')[0], c;
          o.height = 220; o.width = Math.round(220 * img.width / img.height);
          c = o.getContext('2d');
          c.imageSmoothingQuality = 'high';
          c.drawImage(img, 0, 0, o.width, o.height);
          c.globalCompositeOperation = 'source-in';
          c.fillStyle = '#161c30';
          c.fillRect(0, 0, o.width, o.height);
          outlines[name] = o;
        }
        done.resolve();
      };
      img.onerror = done.reject;
      img.src = data;
      return done.promise();
    }));
  }

  function startScene() {
    var box = jQuery('#scene'), density = Math.min(2, window.devicePixelRatio || 1), waiting;
    function size() { return [Math.max(320, Math.round(box.width() * density)), Math.max(320, Math.round(box.height() * density))]; }
    var game = new Phaser.Game({
      type: Phaser.WEBGL, parent: 'scene', backgroundColor: '#0a1330', banner: false, antialias: true,
      width: size()[0], height: size()[1], audio: { noAudio: true }, input: { keyboard: false, mouse: false, touch: false },
      scale: { mode: Phaser.Scale.NONE, zoom: 1 / density },
      scene: {
        create: function () {
          draw.call(this);
          if (splash.open) this.game.events.once(Phaser.Core.Events.POST_RENDER, revealScene);
        }, update: update
      }
    });
    jQuery(window).on('resize', function () {
      clearTimeout(waiting);
      waiting = setTimeout(function () { var s = size(); game.scale.resize(s[0], s[1]); if (scene) scene.scene.restart(); }, 150);
    });
  }


  jQuery(function () {
    if (splash.classList.contains('failed')) return;
    document.getElementById('loading').textContent = 'Preparing the animation…';
    setupDisplay();
    buildControls();
    document.getElementById('use-battery').addEventListener('change', function () {
      var url = new URL(location.href);
      if (this.checked) url.searchParams.set('battery', '1');
      else url.searchParams.delete('battery');
      url.searchParams.set('speed', clock.speed);
      url.searchParams.set('paused', clock.playing ? '0' : '1');
      url.hash = hourIndex() + 1;
      location.replace(url.href);
    });
    var speed = Number(options.get('speed'));
    setSpeed([0.25, 1, 4].includes(speed) ? speed : 0.25);
    goTo(+location.hash.slice(1) || 1, true);          // index.html#5125 opens at hour 5125
    loadPaintings().catch(function () {
      loadingError('Some landscape images could not be loaded.');
      throw new Error('Image loading failed');
    }).then(function () {
      startScene();
      if (options.get('paused') !== '1' && !matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(true);   // starts by itself, unless the computer asks for less movement
    }).catch(function () {
      loadingError('The scene could not start. It needs WebGL: check that hardware acceleration is on in this browser.');
    });
  });
})();

