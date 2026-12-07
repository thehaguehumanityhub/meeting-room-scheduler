// Fetches meeting room bookings from OfficeRnD and writes public/availability.json.
//
// The output holds only room names and busy times. Who booked, company names,
// meeting titles and notes are never written anywhere.
//
// Runs in demo mode (sample bookings) when DEMO_MODE is "true" or when the
// OfficeRnD credentials are not set yet.
//
// Settings (GitHub repository secrets and variables):
//   OFFICERND_CLIENT_ID      secret
//   OFFICERND_CLIENT_SECRET  secret
//   OFFICERND_ORG_SLUG       variable, e.g. humanityhub
//   OFFICERND_API_HOST       variable, optional, default https://app.officernd.com
//   HORIZON_DAYS             variable, optional, default 14 (days ahead to publish)
//   DEMO_MODE                variable, optional, "true" to publish sample data
//   DEBUG_FIELDS             variable, optional, "true" to log the field NAMES
//                            (never the values) of one room and one booking

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = process.env.OUT_FILE || join(ROOT, 'public', 'availability.json');
const CONFIG_FILE = join(ROOT, 'config', 'rooms.json');

const env = (k, d = '') => (process.env[k] ?? '').trim() || d;
const CLIENT_ID = env('OFFICERND_CLIENT_ID');
const CLIENT_SECRET = env('OFFICERND_CLIENT_SECRET');
const ORG_SLUG = env('OFFICERND_ORG_SLUG');
const API_HOST = env('OFFICERND_API_HOST', 'https://app.officernd.com').replace(/\/+$/, '');
const TOKEN_URL = env('OFFICERND_TOKEN_URL', 'https://identity.officernd.com/oauth/token');
const HORIZON_DAYS = Math.min(Math.max(parseInt(env('HORIZON_DAYS', '14'), 10) || 14, 1), 56);
const DEMO = env('DEMO_MODE').toLowerCase() === 'true' || !CLIENT_ID || !CLIENT_SECRET || !ORG_SLUG;
const DEBUG_FIELDS = env('DEBUG_FIELDS').toLowerCase() === 'true';
const SCOPES = 'flex.space.bookings.read flex.space.resources.read';
const PAGE_SIZE = 50;
const MAX_PAGES = 100;

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

async function loadConfig() {
  const cfg = JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
  return {
    timezone: cfg.timezone || 'Europe/Amsterdam',
    rooms: Array.isArray(cfg.rooms) ? cfg.rooms : [],
    combinedRooms: Array.isArray(cfg.combinedRooms) ? cfg.combinedRooms : [],
  };
}

// ---------- OfficeRnD ----------

async function getToken() {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    grant_type: 'client_credentials',
    scope: SCOPES,
  });
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error(`Token request failed: HTTP ${res.status}. Check the client ID, secret and scopes.`);
  const json = await res.json();
  if (!json.access_token) throw new Error('Token response had no access_token.');
  return json.access_token;
}

async function apiGet(token, path, params) {
  const url = new URL(`${API_HOST}/api/v2/organizations/${encodeURIComponent(ORG_SLUG)}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (res.status === 429 && attempt < 3) {
      const wait = Math.min(parseInt(res.headers.get('retry-after') || '10', 10) || 10, 60);
      console.log(`Rate limited, waiting ${wait}s`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`GET ${path} failed: HTTP ${res.status}`);
    return res.json();
  }
}

// Handles both a plain array and a { results, cursorNext } page.
function readPage(body) {
  if (Array.isArray(body)) return { items: body, next: null };
  const items = body?.results ?? body?.data ?? body?.items ?? [];
  const next = body?.cursorNext ?? body?.$cursorNext ?? body?.nextCursor ?? body?.pagination?.cursorNext ?? null;
  return { items: Array.isArray(items) ? items : [], next };
}

async function getAll(token, path, params) {
  const all = [];
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await apiGet(token, path, { ...params, $limit: String(PAGE_SIZE), ...(cursor ? { $cursorNext: cursor } : {}) });
    const { items, next } = readPage(body);
    all.push(...items);
    if (!next || items.length === 0) return all;
    cursor = next;
  }
  console.warn(`Stopped after ${MAX_PAGES} pages of ${path}`);
  return all;
}

const idOf = (v) => (typeof v === 'string' ? v : v?._id ?? v?.id ?? null);
const timeOf = (v) => (typeof v === 'string' ? v : v?.dateTime ?? v?.date ?? null);

async function fetchLive(config) {
  const token = await getToken();

  const resources = await getAll(token, '/resources', { type: 'meeting_room' });
  console.log(`OfficeRnD meeting rooms found: ${resources.length}`);
  if (DEBUG_FIELDS && resources[0]) console.log('Room fields:', Object.keys(resources[0]).join(', '));
  if (DEBUG_FIELDS) {
    // Room names and how combined rooms are linked. No booking or member data.
    const nameOf = new Map(resources.map((r) => [idOf(r), r.name]));
    for (const r of resources) {
      const parents = (Array.isArray(r.parents) ? r.parents : []).map((p) => nameOf.get(idOf(p)) ?? `(unknown ${typeof p})`);
      console.log(`Room "${r.name}": parents [${parents.join(', ')}]`);
    }
  }

  const byName = new Map(resources.map((r) => [norm(r.name), r]));
  const nameOf = new Map(resources.map((r) => [idOf(r), r.name]));

  // Combined rooms. A combined room (such as Forest = Maple + Baobab) is made of
  // smaller rooms. A booking on any of them blocks every room that shares a part.
  // Links come from OfficeRnD's "parents" field, plus any extra links declared in
  // config/rooms.json under "combinedRooms".
  const children = new Map();
  const link = (parentId, childId) => {
    if (!parentId || !childId || parentId === childId) return;
    if (!children.has(parentId)) children.set(parentId, new Set());
    children.get(parentId).add(childId);
  };
  for (const r of resources) for (const p of (Array.isArray(r.parents) ? r.parents : [])) link(idOf(p), idOf(r));
  for (const c of config.combinedRooms) {
    const parent = byName.get(norm(c.officernd));
    if (!parent) { console.warn(`Combined room "${c.officernd}" not found in OfficeRnD: ignored.`); continue; }
    for (const part of c.combines || []) {
      const child = byName.get(norm(part));
      if (!child) { console.warn(`Room "${part}" in combined room "${c.officernd}" not found in OfficeRnD: ignored.`); continue; }
      link(idOf(parent), idOf(child));
    }
  }
  const partsOf = (id, seen = new Set()) => {
    if (seen.has(id)) return new Set();
    seen.add(id);
    const kids = children.get(id);
    if (!kids || !kids.size) return new Set([id]);
    const out = new Set();
    for (const k of kids) for (const x of partsOf(k, seen)) out.add(x);
    return out;
  };
  const parts = new Map(resources.map((r) => [idOf(r), partsOf(idOf(r))]));

  // Rooms to show, matched to OfficeRnD by "officernd" (or by "name" if that is not given).
  let rooms;
  if (config.rooms.length) {
    rooms = [];
    for (const c of config.rooms) {
      const lookup = c.officernd || c.name;
      const r = byName.get(norm(lookup));
      if (!r) { console.warn(`Room "${lookup}" from config/rooms.json not found in OfficeRnD: skipped.`); continue; }
      rooms.push({ id: idOf(r), name: c.name, capacity: c.capacity ?? null });
    }
  } else {
    rooms = resources.map((r) => ({ id: idOf(r), name: r.name, capacity: null }));
  }
  if (rooms.length < config.rooms.length || DEBUG_FIELDS) {
    console.log(`Meeting room names in OfficeRnD: ${resources.map((r) => `"${r.name}"`).join(', ')}`);
  }
  if (!rooms.length) throw new Error('No rooms to show: check the names in config/rooms.json.');
  for (const room of rooms) {
    const blockers = resources.filter((r) => idOf(r) !== room.id && [...parts.get(idOf(r))].some((x) => parts.get(room.id).has(x)));
    if (blockers.length) console.log(`"${room.name}" is also shown as booked when these are booked: ${blockers.map((r) => `"${r.name}"`).join(', ')}`);
  }

  // Bookings on every meeting room, because a booking on a combined room that is
  // not shown on the website still blocks the rooms it is made of.
  const from = new Date(Date.now() - 24 * 3600e3);
  const to = new Date(Date.now() + HORIZON_DAYS * 24 * 3600e3);
  const occurrences = await getAll(token, '/bookings/occurrences', {
    seriesStart: from.toISOString(),
    seriesEnd: to.toISOString(),
    isCancelled: 'false',
    'resource[$in]': resources.map((r) => idOf(r)).join(','),
  });
  console.log(`Booking occurrences received: ${occurrences.length}`);
  if (DEBUG_FIELDS && occurrences[0]) console.log('Booking fields:', Object.keys(occurrences[0]).join(', '));

  const busy = [];
  let skipped = 0;
  for (const o of occurrences) {
    if (o.canceled || o.cancelled || o.isCancelled) continue;
    const bookedParts = parts.get(idOf(o.resource ?? o.resourceId));
    const start = timeOf(o.start);
    const end = timeOf(o.end);
    if (!bookedParts || !start || !end || isNaN(Date.parse(start)) || isNaN(Date.parse(end))) { skipped++; continue; }
    for (const room of rooms) {
      if (![...bookedParts].some((x) => parts.get(room.id).has(x))) continue;
      // Only these three fields are kept.
      busy.push({ room: room.name, start: new Date(start).toISOString(), end: new Date(end).toISOString() });
    }
  }
  if (skipped) console.log(`Bookings skipped (other rooms or unreadable times): ${skipped}`);
  if (occurrences.length && !busy.length) {
    console.warn('Bookings were received but none could be read. Run once with DEBUG_FIELDS=true and check the field names.');
  }
  return { rooms, busy };
}

// ---------- Demo data ----------

function demoData(config) {
  const rooms = (config.rooms.length ? config.rooms : [{ name: 'Room A' }, { name: 'Room B' }])
    .map((c) => ({ id: null, name: c.name, capacity: c.capacity ?? null }));
  // Simple repeatable pseudo-random numbers, so a day looks the same on each run.
  const rand = (seed) => { let x = seed % 2147483647; return () => (x = (x * 48271) % 2147483647) / 2147483647; };
  const busy = [];
  const today = new Date();
  for (let d = 0; d < HORIZON_DAYS; d++) {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + d));
    const dow = day.getUTCDay();
    if (dow === 0 || dow === 6) continue; // no demo bookings at weekends
    rooms.forEach((room, i) => {
      const r = rand(day.getTime() / 864e5 + i * 97 + 13);
      let hour = 8 + Math.floor(r() * 3);
      while (hour < 17) {
        const length = 1 + Math.floor(r() * 3);
        if (r() < 0.55) {
          const start = new Date(day.getTime() + (hour - 1) * 3600e3 + (r() < 0.5 ? 30 : 0) * 60e3); // Amsterdam is UTC+1 in winter
          const end = new Date(start.getTime() + length * 3600e3);
          busy.push({ room: room.name, start: start.toISOString(), end: end.toISOString() });
        }
        hour += length + Math.floor(r() * 2);
      }
    });
  }
  return { rooms, busy };
}

// ---------- Output ----------

function mergeBusy(busy) {
  // Joins overlapping or touching slots in the same room, so the public file
  // does not reveal how many separate bookings there were.
  const out = [];
  const sorted = [...busy].sort((a, b) => a.room.localeCompare(b.room) || a.start.localeCompare(b.start));
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && last.room === b.room && b.start <= last.end) {
      if (b.end > last.end) last.end = b.end;
    } else out.push({ ...b });
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.room.localeCompare(b.room));
}

async function main() {
  const config = await loadConfig();
  console.log(DEMO ? 'Mode: DEMO (sample bookings, not real data)' : `Mode: LIVE (organisation "${ORG_SLUG}")`);
  const { rooms, busy } = DEMO ? demoData(config) : await fetchLive(config);
  const output = {
    generatedAt: new Date().toISOString(),
    demo: DEMO,
    timezone: config.timezone,
    horizonDays: HORIZON_DAYS,
    rooms: rooms.map((r) => ({ name: r.name, capacity: r.capacity })),
    busy: mergeBusy(busy),
  };
  await mkdir(dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(output, null, 1) + '\n');
  console.log(`Wrote ${output.rooms.length} rooms and ${output.busy.length} busy slots to ${OUT_FILE}`);
}

main().catch((err) => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
