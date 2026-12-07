/*
 * The Hague Humanity Hub: meeting room availability (read-only).
 *
 * Usage, for example in a Shortcoder snippet:
 *   <div class="thhh-room-availability"
 *        data-src="https://thehaguehumanityhub.github.io/meeting-room-scheduler/availability.json"></div>
 *   <link rel="stylesheet" href="https://thehaguehumanityhub.github.io/meeting-room-scheduler/room-availability.css">
 *   <script src="https://thehaguehumanityhub.github.io/meeting-room-scheduler/room-availability.js" defer></script>
 *
 * Optional attributes on the div:
 *   data-open="08:00"        first hour shown (default 08:00)
 *   data-close="18:00"       last hour shown (default 18:00)
 *   data-days="7"            how many days visitors can step through (default 7)
 *   data-stale-hours="3"     hide the calendar if the data is older than this (default 3)
 *   data-title="..."         heading text (default "Meeting room availability")
 */
(function () {
  'use strict';

  var TZ = 'Europe/Amsterdam';

  function toMinutes(hhmm, fallback) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : fallback;
  }

  // Day key (YYYY-MM-DD) and minutes since midnight in Amsterdam time.
  var partsFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  function local(date) {
    var p = {};
    partsFormat.formatToParts(date).forEach(function (x) { p[x.type] = x.value; });
    return { day: p.year + '-' + p.month + '-' + p.day, min: parseInt(p.hour, 10) * 60 + parseInt(p.minute, 10) };
  }

  function addDays(dayKey, n) {
    var d = new Date(dayKey + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  var dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  function dayLabel(dayKey, todayKey) {
    var label = dayFormat.format(new Date(dayKey + 'T12:00:00Z'));
    if (dayKey === todayKey) return 'Today, ' + label;
    if (dayKey === addDays(todayKey, 1)) return 'Tomorrow, ' + label;
    return label;
  }

  function hhmm(min) {
    var h = Math.floor(min / 60), m = min % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function ago(iso) {
    var mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    if (mins < 1) return 'just now';
    if (mins === 1) return '1 minute ago';
    if (mins < 60) return mins + ' minutes ago';
    var h = Math.round(mins / 60);
    return h === 1 ? '1 hour ago' : h + ' hours ago';
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Busy minutes for one room on one day, clipped to opening hours.
  function slotsFor(data, room, dayKey, open, close) {
    var out = [];
    data.busy.forEach(function (b) {
      if (b.room !== room) return;
      var s = local(new Date(b.start)), e = local(new Date(b.end));
      if (e.day < dayKey || s.day > dayKey) return;
      var from = s.day < dayKey ? 0 : s.min;
      var to = e.day > dayKey ? 1440 : e.min;
      from = Math.max(from, open); to = Math.min(to, close);
      if (to > from) out.push({ from: from, to: to });
    });
    return out;
  }

  function render(root, data, state) {
    var open = state.open, close = state.close, span = close - open;
    var now = local(new Date());
    var pct = function (min) { return ((min - open) / span * 100).toFixed(3) + '%'; };

    root.innerHTML = '';
    var wrap = el('div', 'thhh-ra');

    var head = el('div', 'thhh-ra__head');
    head.appendChild(el('h3', 'thhh-ra__title', state.title));
    var nav = el('div', 'thhh-ra__nav');
    var prev = el('button', 'thhh-ra__btn', '‹');
    prev.type = 'button'; prev.setAttribute('aria-label', 'Previous day');
    prev.disabled = state.offset <= 0;
    var dayText = el('p', 'thhh-ra__day', dayLabel(state.day, now.day));
    dayText.setAttribute('aria-live', 'polite');
    var next = el('button', 'thhh-ra__btn', '›');
    next.type = 'button'; next.setAttribute('aria-label', 'Next day');
    next.disabled = state.offset >= state.maxDays - 1;
    prev.addEventListener('click', function () { state.offset--; state.day = addDays(now.day, state.offset); render(root, data, state); });
    next.addEventListener('click', function () { state.offset++; state.day = addDays(now.day, state.offset); render(root, data, state); });
    nav.appendChild(prev); nav.appendChild(dayText); nav.appendChild(next);
    head.appendChild(nav);
    wrap.appendChild(head);

    var scroll = el('div', 'thhh-ra__scroll');
    var grid = el('div', 'thhh-ra__grid');

    // Hour labels
    var hours = el('div', 'thhh-ra__row thhh-ra__row--hours');
    hours.setAttribute('aria-hidden', 'true');
    hours.appendChild(el('div', 'thhh-ra__room'));
    var hourTrack = el('div', 'thhh-ra__track thhh-ra__track--hours');
    for (var h = Math.ceil(open / 60) * 60; h <= close; h += 60) {
      var lab = el('span', 'thhh-ra__hour', hhmm(h));
      lab.style.left = pct(h);
      hourTrack.appendChild(lab);
    }
    hours.appendChild(hourTrack);
    grid.appendChild(hours);

    var isToday = state.day === now.day;
    data.rooms.forEach(function (room) {
      var row = el('div', 'thhh-ra__row');
      var name = el('div', 'thhh-ra__room');
      name.appendChild(el('span', 'thhh-ra__room-name', room.name));
      if (room.capacity) name.appendChild(el('span', 'thhh-ra__room-cap', 'up to ' + room.capacity));
      row.appendChild(name);

      var track = el('div', 'thhh-ra__track');
      var slots = slotsFor(data, room.name, state.day, open, close);
      var spoken = [];

      for (var g = Math.ceil(open / 60) * 60 + 60; g < close; g += 60) {
        var line = el('span', 'thhh-ra__gridline'); line.style.left = pct(g); track.appendChild(line);
      }
      if (isToday && now.min > open) {
        var past = el('span', 'thhh-ra__past');
        past.style.width = pct(Math.min(now.min, close));
        track.appendChild(past);
      }
      slots.forEach(function (s) {
        var b = el('span', 'thhh-ra__busy');
        b.style.left = pct(s.from);
        b.style.width = ((s.to - s.from) / span * 100).toFixed(3) + '%';
        b.title = 'Booked ' + hhmm(s.from) + ' to ' + hhmm(s.to);
        track.appendChild(b);
        spoken.push(hhmm(s.from) + ' to ' + hhmm(s.to));
      });
      if (isToday && now.min >= open && now.min <= close) {
        var nowLine = el('span', 'thhh-ra__now'); nowLine.style.left = pct(now.min); track.appendChild(nowLine);
      }
      track.setAttribute('role', 'img');
      track.setAttribute('aria-label', room.name + ': ' + (spoken.length ? 'booked ' + spoken.join(', ') : 'no bookings between ' + hhmm(open) + ' and ' + hhmm(close)));
      row.appendChild(track);
      grid.appendChild(row);
    });

    scroll.appendChild(grid);
    wrap.appendChild(scroll);

    var foot = el('div', 'thhh-ra__foot');
    var legend = el('p', 'thhh-ra__legend');
    var k1 = el('span', 'thhh-ra__key thhh-ra__key--free'); k1.setAttribute('aria-hidden', 'true');
    var k2 = el('span', 'thhh-ra__key thhh-ra__key--busy'); k2.setAttribute('aria-hidden', 'true');
    legend.appendChild(k1); legend.appendChild(document.createTextNode('Available'));
    legend.appendChild(k2); legend.appendChild(document.createTextNode('Booked'));
    if (isToday && now.min > open) {
      var k3 = el('span', 'thhh-ra__key thhh-ra__key--past'); k3.setAttribute('aria-hidden', 'true');
      legend.appendChild(k3); legend.appendChild(document.createTextNode('Earlier today'));
    }
    foot.appendChild(legend);
    var meta = el('p', 'thhh-ra__meta', 'Times in The Hague. Updated ' + ago(data.generatedAt) + '.');
    if (data.demo) {
      meta.textContent = '';
      meta.appendChild(el('strong', 'thhh-ra__demo', 'Sample data for testing, not real bookings.'));
      meta.appendChild(document.createTextNode(' Updated ' + ago(data.generatedAt) + '.'));
    }
    foot.appendChild(meta);
    wrap.appendChild(foot);

    root.appendChild(wrap);
  }

  function init(root) {
    if (root.getAttribute('data-thhh-ready')) return;
    root.setAttribute('data-thhh-ready', '1');
    var src = root.getAttribute('data-src');
    if (!src) { root.hidden = true; return; }

    var open = toMinutes(root.getAttribute('data-open'), 480);
    var close = toMinutes(root.getAttribute('data-close'), 1080);
    if (close <= open) { open = 480; close = 1080; }
    var staleMs = (parseFloat(root.getAttribute('data-stale-hours')) || 3) * 3600e3;

    root.hidden = true; // stays hidden unless good data arrives
    var url = src + (src.indexOf('?') === -1 ? '?' : '&') + 't=' + Math.floor(Date.now() / 60000);
    fetch(url, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        if (!data || !Array.isArray(data.rooms) || !Array.isArray(data.busy) || !data.generatedAt) throw new Error('Unexpected data');
        if (Date.now() - Date.parse(data.generatedAt) > staleMs) throw new Error('Data is out of date');
        var maxDays = Math.max(1, Math.min(parseInt(root.getAttribute('data-days'), 10) || 7, data.horizonDays || 14));
        var state = {
          open: open, close: close, offset: 0, maxDays: maxDays,
          day: local(new Date()).day,
          title: root.getAttribute('data-title') || 'Meeting room availability'
        };
        render(root, data, state);
        root.hidden = false;
      })
      .catch(function (err) {
        root.hidden = true;
        if (window.console) console.warn('Room availability hidden: ' + err.message);
      });
  }

  function start() {
    var nodes = document.querySelectorAll('.thhh-room-availability');
    for (var i = 0; i < nodes.length; i++) init(nodes[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
