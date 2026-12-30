/* The merit order: how demand and the costs of the plants lead to the price, hour by hour.
   Width of a bar: available capacity. Height: variable cost. Colour: technology, solid for power used and hatched for unused capacity. All from one run of IES Optimiser.
   index.js announces each new hour with the event 'hour'; load this file before it. */
(function () {
  'use strict';

  if (!window.CONFIG || !window.RUN) {
    jQuery('#merit').prop('hidden', true);          // a run whose prices the merit order does not explain: only the landscape, and no technology in the table
    return;
  }

  /* ------------------------------------------------------------------ data of the run */

  var GROUPS = CONFIG.technologies, UNIT = CONFIG.currency + '/MWh';
  var battery = RUN.result.battery;
  var DEMAND = RUN.profiles[RUN.result.demand.e.profile], PRICE = RUN.result.demand.e.shadow_prices.demand_match;
  function technology(iden) {
    return GROUPS.find(function (g) { return g.generators.includes(iden); });
  }

  /* As the optimiser does: a profile gives the shape, the capacity factor its mean, and the capacity the MW */
  var PLANTS = RUN.result.generator.map(function (g) {
    var p = RUN.profiles[g.profile], sum = p.reduce(function (a, b) { return a + b; }, 0);
    var scale = g.capacity_factor * g.c_prod * p.length / sum;
    return {
      name: g.iden, cost: g.var_cost_prod, emissions: g.var_emis_prod, output: g.e_prod, available: p.map(function (v) { return v * scale; }),
      group: technology(g.iden)
    };
  });

  /* The bars of one hour, from the lowest cost to the highest. MW and USD per MWh */
  function meritOrder(h) {
    var bars = [], x = 0;
    PLANTS.forEach(function (p) {
      var available = p.available[h], bar;
      if (available <= 0) return;                      // the blocks of other months, for example
      bar = bars.filter(function (b) { return b.group === p.group && b.cost === p.cost && b.emissions === p.emissions; })[0];
      if (!bar) bars.push(bar = { group: p.group, cost: p.cost, emissions: p.emissions, available: 0, used: 0, plants: [] });
      bar.available += available;
      bar.used += p.output[h];
      bar.plants.push({ name: p.name, available: available });
    });
    bars.sort(function (a, b) { return a.cost - b.cost || GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group); });
    var net = battery ? battery.e_char[h] - battery.e_disc[h] : 0;
    var effective = DEMAND[h] + net, renewables = [], excess = false;
    // The two zero-cost sources tie. CONFIG orders solar first for display only.
    bars.forEach(function (b) {
      b.from = x;
      x += b.available;
      if (b.cost === 0) {
        renewables.push(b);
        b.used = Math.max(0, Math.min(b.available, effective - b.from));
        if (b.available - b.used > 1e-6) excess = true;
      }
    });
    // Storage can move the marginal price away from the demand crossing.
    var setters = excess && Math.abs(PRICE[h]) < 1e-6 ? renewables : bars.filter(function (b) {
      return b.used > 1e-6 && b.used < b.available - 1e-6 && Math.abs(b.cost - PRICE[h]) < 1e-6;
    });
    var label = setters.map(function (b) { return b.group.name; }).join(' / ');
    return { bars: bars, demand: DEMAND[h], effective: effective, price: PRICE[h],
      setters: setters, setter: setters.length === 1 ? setters[0] : null, setterLabel: label };
  }

  /* ------------------------------------------------------------------ drawing */

  /* The axes are the same all year. Only the price scale depends on the run */
  function axis(highest) {
    var power = Math.pow(10, Math.floor(Math.log10(highest)) - 1), step = [1, 2, 5, 10, 20, 50].map(function (s) { return s * power; }).filter(function (s) { return highest / s <= 8; })[0];
    return { step: step, end: Math.ceil(highest / step) * step };
  }
  var HIGHEST = Math.max.apply(null, PRICE.concat(PLANTS.map(function (p) { return p.cost; })));
  // Peak demand plus maximum battery charging stays below 4.5 GW.
  var POWER = { end: 4.5, step: 0.5 };
  var limitMW = POWER.end * 1000;
  var COST = axis(HIGHEST);
  var LEFT = 40, RIGHT = 16, TOP = 12, BOTTOM = 62;
  var STILL = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var svg = jQuery('#merit svg'), box = { w: 0, h: 0 }, now = null, last = 0, gap = 1, frame = 0, before = 0, pointer = null;

  function add(name, attributes, parent) {
    return jQuery(document.createElementNS('http://www.w3.org/2000/svg', name)).attr(attributes || {}).appendTo(parent || svg);
  }
  function X(mw) { return LEFT + (box.w - LEFT - RIGHT) * mw / 1000 / POWER.end; }
  function Y(cost) { return box.h - BOTTOM - (box.h - TOP - BOTTOM) * cost / COST.end; }

  var STRIP = 7;                                       // plants without variable cost have no height: a thin strip below the axis
  var scale = add('g'), marks = {};
  var patterns = add('defs');
  GROUPS.forEach(function (g, index) {
    var id = 'unused-' + index;
    var pattern = add('pattern', { id: id, width: 7, height: 7, patternUnits: 'userSpaceOnUse' }, patterns);
    add('rect', { width: 7, height: 7, fill: g.colour, opacity: .16 }, pattern);
    add('path', { d: 'M-1 1L1 -1 M0 7L7 0 M6 8L8 6', stroke: g.colour, 'stroke-width': 1.6 }, pattern);
    var o = add('g');
    marks[g.name] = {
      all: o, used: add('rect', { 'class': 'bar used', fill: g.colour }, o), idle: add('rect', { 'class': 'bar idle', fill: 'url(#' + id + ')' }, o),
      label: add('text', { 'text-anchor': 'middle' }, o).text(g.name)
    };
  });
  var setter = add('rect', { 'class': 'setter' });
  var band = add('rect', { opacity: .18 }), effectiveLine = add('line', { 'stroke-width': 2 });
  var arrow = add('path', { 'stroke-width': 2, fill: 'none', 'stroke-linejoin': 'round' });
  var priceLine = add('line', { 'class': 'line' }), demandLine = add('line', { 'class': 'line' }), dot = add('circle', { r: 4.5 });
  var priceLabel = add('text', { id: 'price-label' }), demandLabel = add('text', { id: 'demand-label' });

  /* The labels move with their lines, 5 pixels away: the price above its line, starting where the line starts, and the demand to the right of
     its line, as high as its top. In a low graph, the demand moves up a little, above the tallest bar. On narrow screens, the unit
     of the price has a line of its own */
  demandLabel.text('Demand (GW)');
  function writePriceLabel(wide) {
    priceLabel.text(wide ? 'Price level (' + CONFIG.currency + ' per MWh)' : '');
    if (!wide) ['Price level', '(' + UNIT + ')'].forEach(function (text, i) { add('tspan', { x: LEFT - 1, dy: i * 14 }, priceLabel).text(text); });
  }
  function placeLabels(x, y) {                         // x: demand line, y: price line
    priceLabel.attr({ x: LEFT - 1, y: y - (box.w > 700 ? 9 : 23) });
    demandLabel.attr({ x: x + (x > box.w - 110 ? -6 : 6), 'text-anchor': x > box.w - 110 ? 'end' : 'start', y: Math.min(TOP + 9, Y(HIGHEST) - 5) });
  }

  function drawScale() {
    var v, wide;
    box = { w: jQuery('#merit').width(), h: jQuery('#merit').height() };
    wide = box.w > 700;
    scale.empty();
    writePriceLabel(wide);
    add('line', { 'class': 'zero', x1: LEFT, x2: box.w - RIGHT, y1: Y(0), y2: Y(0) }, scale);
    for (v = 0; v <= COST.end; v += COST.step) add('text', { x: LEFT - 8, y: Y(v) + 4, 'text-anchor': 'end', 'class': 'number' }, scale).text(+v.toFixed(6));
    for (v = 0; v <= POWER.end; v += POWER.step) add('text', { x: X(v * 1000), y: box.h - 4, 'text-anchor': 'middle', 'class': 'number' }, scale).text(+v.toFixed(6));
  }

  /* What is drawn: numbers only, so that they can glide from one hour to the next */
  function picture(m) {
    var p = { demand: m.demand, effective: m.effective, price: m.price };
    m.bars.forEach(function (b) { p[b.group.name] = [b.from, b.available, b.cost, b.used]; });
    return p;
  }
  function towards(a, b, k) {                          // k = 1: exactly b
    if (typeof b === 'number') return k === 1 || a === undefined ? b : a + (b - a) * k;
    return b.map(function (v, i) { return towards(a && a[i], v, k); });
  }

  function names(bars) {
    var list = bars.map(function (b) {
      var text = b.name;
      return { name: b.name, text: text, size: 7.4 * text.length, middle: b.middle, x: b.middle, width: b.width };
    }).filter(function (l) { return l.width > l.size; }).sort(function (a, b) { return a.middle - b.middle; });
    for (var n = 0; n < 40; n++) list.forEach(function (l, i) {
      var next = list[i + 1], over = next ? l.x + l.size / 2 + 5 - (next.x - next.size / 2) : 0;
      if (over > 0) { l.x -= over / 2; next.x += over / 2; }
    });
    return list;
  }

  /* Names of the zero-cost plants, exactly below their brackets: in a second row where the first one is taken */
  function below(spans, taken) {
    var rows = [taken.map(function (l) { return [l.x - l.size / 2, l.x + l.size / 2]; }), []];
    return spans.map(function (s) {
      var half = 3.7 * s.name.length, a = s.middle - half, b = s.middle + half;
      var row = [0, 1].filter(function (i) { return rows[i].every(function (o) { return b + 5 < o[0] || a - 5 > o[1]; }); })[0];
      if (row === undefined) return { name: s.name, text: '' };
      rows[row].push([a, b]);
      return { name: s.name, text: s.name, x: s.middle, row: row, size: 2 * half };
    });
  }

  var continuation = add('path', { fill: 'none', stroke: '#fff', 'stroke-width': 2, visibility: 'hidden' });
  add('title', {}, continuation).text('Available supply exceeds 4.5 GW');

  function draw(p) {
    var overflow = false;
    setter.attr('visibility', now.setter ? 'visible' : 'hidden');
    var bars = [], spans = [];
    GROUPS.forEach(function (g) {
      var o = marks[g.name], v = p[g.name];
      if (v && v[0] + v[1] > limitMW) overflow = true;
      if (!v || v[0] >= limitMW) { o.all.attr('display', 'none'); return; }
      var x = X(v[0]), width = X(Math.min(limitMW, v[0] + v[1])) - x, free = !(v[2] > 0), y = free ? Y(0) + 4 : Y(v[2]), height = free ? STRIP : Y(0) - y, used = Math.max(0, Math.min(width, X(v[0] + v[3]) - x));
      o.all.removeAttr('display');
      if (!free) bars.push({ name: g.name, middle: x + width / 2, width: width });
      else if (width > 5) spans.push({ name: g.name, middle: x + width / 2 });
      o.used.attr({ x: x, y: y, width: used, height: height });
      o.idle.attr({ x: x + used, y: y, width: width - used, height: height });
      if (now.setter && g === now.setter.group) setter.attr({ x: x, y: y, width: width, height: height });
    });
    continuation.attr({
      visibility: overflow ? 'visible' : 'hidden',
      d: 'M' + X(limitMW) + ' ' + Y(0) + 'h12m-5 -5l5 5 -5 5'
    });
    var list = names(bars);
    list = list.concat(below(spans, list));
    GROUPS.forEach(function (g) {
      var l = list.filter(function (o) { return o.name === g.name; })[0], o = marks[g.name], text = l ? l.text : '';
      if (text !== o.text) o.label.text(o.text = text);
      if (text) o.label.attr({ x: l.x, y: Y(0) + (l.row ? 42 : 28) });
    });
    var x = X(p.demand), end = X(p.effective), delta = end - x, width = Math.abs(delta);
    var colour = delta > 0 ? 'var(--charging)' : 'var(--discharging)';
    var yArrow = TOP + 25, head = end - Math.sign(delta) * 5;
    band.attr({ x: Math.min(x, end), width: width, y: TOP, height: Math.max(0, Y(0) - TOP), fill: colour });
    effectiveLine.attr({ x1: end, x2: end, y1: TOP, y2: Y(0), stroke: colour, opacity: width > .01 ? 1 : 0 });
    arrow.attr({ stroke: colour, d: width < 10 ? '' :
      'M' + x + ' ' + yArrow + 'H' + end + ' M' + head + ' ' + (yArrow - 4) + 'L' + end + ' ' + yArrow + 'L' + head + ' ' + (yArrow + 4) });
    priceLine.attr({ x1: LEFT, x2: end, y1: Y(p.price), y2: Y(p.price) });
    demandLine.attr({ x1: x, x2: x, y1: TOP, y2: Y(0) });
    dot.attr({ cx: end, cy: Y(p.price) });
    placeLabels(x, Y(p.price));
  }

  /* Bars glide to the new hour, faster when the hours follow each other faster, and stop at its exact values */
  var target, current = {}, shownHour = 0;
  function move(time) {
    var k = 1 - Math.exp(-Math.min(time - before, 100) / 1000 / Math.min(0.15, gap / 4)), done = STILL || time - last > 1000;
    before = time;
    Object.keys(current).forEach(function (n) { if (!(n in target)) delete current[n]; });
    Object.keys(target).forEach(function (n) { current[n] = towards(current[n], target[n], done ? 1 : k); });
    draw(current);
    frame = done ? 0 : requestAnimationFrame(move);
  }

  function playing() { return jQuery('#play').hasClass('playing'); }

  // OCGT remains on the supply curve but never generates in this run.
  var generation = Array.from(document.querySelectorAll('#generation [data-source]'), function (item) {
    var name = item.dataset.source;
    var plant = PLANTS.find(function (p) { return p.group.name === name; });
    item.style.setProperty('--technology', plant.group.colour);
    var label = document.createElement('span'), value = document.createElement('strong');
    label.textContent = name;
    var unit = document.createElement('small');
    unit.textContent = 'MW used';
    item.append(label, value, unit);
    return { group: plant.group, value: value };
  });
  var powerFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  function formatMW(mw) {
    return powerFormat.format(Math.max(0, mw));
  }

  function showBattery(h) {
    var stored = battery.e_strg[h], percent = stored / battery.c_strg * 100;
    var charge = battery.e_char[h], discharge = battery.e_disc[h], net = charge - discharge;
    var mode = net > 1e-6 ? 'Charging' : net < -1e-6 ? 'Discharging' : 'Idle';
    jQuery('#battery').attr('data-mode', mode);
    jQuery('#soc').text(Math.round(percent) + '%');
    jQuery('#charge-track').attr('aria-valuenow', Math.round(percent)).children().css('width', percent + '%');
    jQuery('#flow').text(mode === 'Idle' ? mode : mode + ' ' + formatMW(Math.abs(net)) + ' MW');
  }

  function show(h) {
    now = meritOrder(h);
    generation.forEach(function (g) {
      var bar = now.bars.find(function (b) { return b.group === g.group; });
      g.value.textContent = formatMW(bar ? bar.used : 0);
    });
    if (battery) showBattery(h);
    var time = performance.now();
    gap = Math.max(0.02, Math.min(1, (time - last) / 1000));
    last = time;
    shownHour = h;
    target = picture(now);
    jQuery('#technology').toggleClass('shared', now.setters.length > 1).text(now.setterLabel || '–');
    if (!playing()) svg.attr('aria-label', 'Merit order. Demand ' + formatMW(now.demand) + ' megawatts, effective demand ' + formatMW(now.effective) + ' megawatts, marginal price ' + now.price.toFixed(0) + ' ' + CONFIG.currency + ' per megawatt-hour' + (now.setterLabel ? ', set by ' + now.setterLabel : ''));
    details();
    if (!frame) { before = time; frame = requestAnimationFrame(move); }
  }

  /* ------------------------------------------------------------------ details of a bar, while the clock stands still */

  function details() {
    var mw = pointer === null ? -1 : (pointer - LEFT) / (box.w - LEFT - RIGHT) * POWER.end * 1000, bar, tip = jQuery('#plant'), rows, left;
    if (mw >= 0 && mw < limitMW && !playing()) bar = now.bars.filter(function (b) { return mw >= b.from && mw < b.from + b.available; })[0];
    tip.prop('hidden', !bar);
    if (!bar) return;
    function powerLabel(v) { return formatMW(v) + ' MW'; }
    rows = [['Variable cost', bar.cost.toFixed(0) + ' ' + UNIT], ['Available', powerLabel(bar.available)], ['Used', powerLabel(bar.used)], ['Unused', powerLabel(bar.available - bar.used)], ['Emissions', bar.emissions.toFixed(0) + ' kg CO₂/MWh']];
    tip.empty().append(jQuery('<b>').text(bar.group.name + (now.setters.includes(bar) ? ' · Price setter ' + now.setterLabel : '')));
    if (bar.plants.length > 1) bar.plants.forEach(function (p) { rows.push([p.name, powerLabel(p.available)]); });
    var body = jQuery('<table>').appendTo(tip);
    rows.forEach(function (r) { jQuery('<tr>').append(jQuery('<td>').text(r[0]), jQuery('<td>').text(r[1])).appendTo(body); });
    left = (X(bar.from) + X(Math.min(limitMW, bar.from + bar.available)) - tip.outerWidth()) / 2;
    tip.css({ left: Math.max(0, Math.min(box.w - tip.outerWidth(), left)), bottom: box.h - Y(bar.cost) + 12 });
  }
  svg.on('pointermove pointerdown', function (e) { pointer = e.clientX - this.getBoundingClientRect().left; details(); });
  svg.on('pointerleave', function () { pointer = null; details(); });
  jQuery(document).on('click keyup', function () { if (now) details(); });          // the clock may have started or stopped

  /* ------------------------------------------------------------------ start */

  jQuery(document).on('hour', function (e, h) { show(h); });
  jQuery(window).on('resize', function () { if (now) { drawScale(); show(shownHour); draw(current); } });
  drawScale();
  function availability(name) {
    return PLANTS.find(function (p) { return p.name === name; }).available;
  }
  window.MERIT = { availability: availability, at: meritOrder, names: names, below: below, draw: function (h) { now = meritOrder(h); draw(picture(now)); } };                   // for checks in the console
}());
