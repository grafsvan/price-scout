#!/usr/bin/env node
// price-scout: read public shop prices, keep dated snapshots, show what changed, compare with your own prices.
// Needs Node 22+. No npm packages, no keys.
import fs from 'node:fs';
import path from 'node:path';
import { woo, shopify, jsonLd, listing, classify, clean } from './read.mjs';

const UA = 'price-scout/1.0 (reads public prices, a few pages per visit)';
const fail = (m) => { console.error('ERROR: ' + m); process.exit(1); };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { fail(`cannot read ${f}: ${e.message}`); } };
const args = { _: [] };
for (let i = 2, a = process.argv; i < a.length; i++) {
  if (!a[i].startsWith('--')) args._.push(a[i]);
  else if (a[i + 1] === undefined || a[i + 1].startsWith('--')) args[a[i].slice(2)] = true;
  else args[a[i].slice(2)] = a[++i];
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
class Refused extends Error {}
class Forbidden extends Refused {} // robots.txt: another way in may still be allowed

// robots.txt: the longest matching rule for "*" wins, Allow wins a tie
export function robotsAllow(txt, url) {
  const groups = []; let g = null, open = false;
  for (const line of txt.split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').match(/^\s*(user-agent|allow|disallow)\s*:\s*(.*?)\s*$/i);
    if (!m) continue;
    if (/user-agent/i.test(m[1])) { if (!open) groups.push(g = { ua: [], rules: [] }); g.ua.push(m[2].toLowerCase()); open = true; }
    else { open = false; if (g && m[2]) g.rules.push([/^allow/i.test(m[1]), m[2]]); }
  }
  const u = new URL(url), p = u.pathname + u.search;
  let best = [true, -1];
  for (const [allow, rule] of groups.filter((x) => x.ua.some((a) => a === '*' || a === 'price-scout')).flatMap((x) => x.rules)) {
    const re = new RegExp('^' + rule.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\?\$$/, (s) => (s === '$' ? '$' : s)));
    if (re.test(p) && (rule.length > best[1] || (rule.length === best[1] && allow))) best = [allow, rule.length];
  }
  return best[0];
}

function visitor(delay) {
  const robots = new Map(); let last = 0;
  const raw = async (url) => {
    const pause = last + delay - Date.now(); if (pause > 0) await wait(pause);
    last = Date.now();
    try { return await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ka,en;q=0.8,ru;q=0.6' }, signal: AbortSignal.timeout(25000) }); }
    catch (e) { throw new Refused(`no answer (${e.cause?.code ?? e.name})`); }
  };
  return async (url) => {
    const o = new URL(url).origin;
    if (!robots.has(o)) { const r = await raw(o + '/robots.txt'); robots.set(o, r.ok && !/<html/i.test(r.headers.get('content-type') ?? '') ? await r.text() : ''); }
    if (!robotsAllow(robots.get(o), url)) throw new Forbidden('robots.txt says no: ' + new URL(url).pathname);
    let r = await raw(url);
    // "too many, come back in N seconds": wait as told, once
    const later = Number(r.headers.get('retry-after'));
    if (r.status === 429 && later > 0 && later <= 90) { await wait(later * 1000 + 500); r = await raw(url); }
    if ([401, 403, 429, 503].includes(r.status)) throw new Refused(`the shop refuses automatic reading (${r.status})`);
    return r;
  };
}

async function readShop(shop, pages) {
  const get = visitor(shop.delay ?? 1500), first = new URL(shop.url), origin = first.origin, cap = shop.pages ?? pages;
  const type = shop.type ?? 'auto';
  const done = (kind, rows, partial) => ({ kind, rows, partial: !!partial });
  const asJson = async (u) => { let r; try { r = await get(u); } catch (e) { if (e instanceof Forbidden && type === 'auto') return null; throw e; } if (!r.ok || !/json/.test(r.headers.get('content-type') ?? '')) return null; try { return { data: await r.json(), head: r.headers }; } catch { return null; } };
  if (type === 'auto' || type === 'woo') {
    const u = (n) => `${origin}/wp-json/wc/store/v1/products?per_page=100&page=${n}`;
    const a = await asJson(u(1));
    if (Array.isArray(a?.data) && a.data.length) {
      const all = [...a.data], total = Number(a.head.get('x-wp-totalpages')) || 1;
      for (let n = 2; n <= Math.min(total, cap); n++) all.push(...((await asJson(u(n)))?.data ?? []));
      return done('woo', woo(all), total > cap);
    }
    if (type === 'woo') return done('woo', []);
  }
  if (type === 'auto' || type === 'shopify') {
    const all = []; let n = 1, more = true, cur;
    for (; n <= cap && more; n++) {
      const a = await asJson(`${origin}/products.json?limit=250&page=${n}`);
      if (!Array.isArray(a?.data?.products)) break;
      all.push(...a.data.products); more = a.data.products.length === 250;
    }
    if (all.length) {
      cur = shop.currency; if (!cur) { const h = await (await get(origin + '/')).text(); cur = h.match(/Shopify\.currency\s*=\s*\{"active":"(\w+)"/)?.[1]; }
      return done('shopify', shopify(all, origin, cur), more);
    }
    if (type === 'shopify') return done('shopify', []);
  }
  // plain pages: the addresses given, and their "page 2, 3..." links
  const queue = [shop.url, ...(shop.more ?? [])].map((u) => new URL(u, origin).href), seen = new Set(), rows = new Map(); let kind = 'page';
  while (queue.length && seen.size < cap) {
    const u = queue.shift(); if (seen.has(u)) continue; seen.add(u);
    const r = await get(u); if (!r.ok) { if (seen.size === 1) throw new Refused(`page answers ${r.status}`); continue; }
    const html = await r.text();
    let found = listing(html, r.url, shop); const ld = jsonLd(html, r.url);
    if (ld.length > found.length) { found = ld; kind = 'json-ld'; }
    const cat = shop.names?.[new URL(u).pathname];
    for (const x of found) { const old = rows.get(x.url); if (cat) x.cats.push(cat); if (old) old.cats = [...new Set([...old.cats, ...x.cats])]; else rows.set(x.url, x); }
    for (const m of html.matchAll(/href\s*=\s*["']([^"']*(?:[?&]page=\d+|\/page\/\d+\/?)[^"']*)["']/gi)) {
      try { const v = new URL(m[1].replace(/&amp;/g, '&'), r.url).href; if (new URL(v).host === new URL(r.url).host && !seen.has(v) && !queue.includes(v)) queue.push(v); } catch { /* odd link */ }
    }
  }
  return done(kind, [...rows.values()], queue.some((u) => !seen.has(u)));
}

async function visit(shop, pages) {
  const t = Date.now();
  if (!shop.name || !/^https?:/.test(shop.url ?? '')) fail(`every shop needs "name" and "url": ${JSON.stringify(shop)}`);
  try {
    const r = await readShop(shop, pages);
    const rows = r.rows.filter((x) => !shop.skip || !new RegExp(shop.skip, 'i').test(x.name))
      .map(({ cats, ...x }) => ({ shop: shop.name, ...x, name: x.name || '(no name) ' + new URL(x.url).pathname, ...classify(x.name, cats, shop), currency: x.currency ?? shop.currency ?? 'GEL' })).filter((x) => x.kind !== 'voucher');
    const status = !rows.length ? 'EMPTY' : r.partial ? 'PARTIAL' : 'OK';
    return { name: shop.name, status, kind: r.kind, n: rows.length, seconds: Math.round((Date.now() - t) / 1000),
      ...(status === 'EMPTY' && { why: 'the page opened but no prices were found; it may be drawn by a script, parked, or need "sign"/"product" in the shop entry' }), ...(status === 'PARTIAL' && { why: `stopped after ${shop.pages ?? pages} pages` }), rows };
  } catch (e) { if (!(e instanceof Refused)) throw e; return { name: shop.name, status: 'NOT READ', n: 0, why: e.message, rows: [] }; }
}

// ---- numbers
const sorted = (a) => [...a].sort((x, y) => x - y);
const at = (s, q) => { const i = (s.length - 1) * q, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l); };
const money = (n) => (Math.round(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }).replace(/,/g, ' ');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map((_, i) => (i ? '---:' : '---')).join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const KA = { ring: 'ბეჭედი', earrings: 'საყურე', necklace: 'ყელსაბამი', bracelet: 'სამაჯური', brooch: 'გულსაბნევი', wallet: 'საფულე', cardholder: 'საბარათე', bag: 'ჩანთა', belt: 'ქამარი', keyring: 'ბრელოკი', set: 'ნაკრები', passport: 'საპასპორტე', scarf: 'შარფი', tag: 'ბეიჯი', other: 'სხვა', silver: 'ვერცხლი', gold: 'ოქრო', leather: 'ტყავი', bronze: 'ბრინჯაო', textile: 'ქსოვილი' };
const label = (k, m) => (KA[k] ?? k) + (m ? ', ' + (KA[m] ?? m) : '');
const cell = (s) => String(s).replace(/\|/g, '/').replace(/[[\]]/g, '');
const latest = (dir) => fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
const snapOf = (p) => { if (!p) fail('give a snapshot file or folder'); if (!fs.existsSync(p)) fail('not found: ' + p); if (fs.statSync(p).isDirectory()) { const l = latest(p); if (!l.length) fail('no snapshots in ' + p); return readJson(path.join(p, l.at(-1))); } return readJson(p); };
const emit = (text) => { if (typeof args.md === 'string') { fs.writeFileSync(args.md, text + '\n'); console.log('wrote ' + args.md); } else console.log(text); };

function diff(a, b) {
  const ok = (s, n) => s.shops.find((x) => x.name === n)?.status;
  const key = (r) => r.shop + ' ' + r.url, was = new Map(a.rows.map((r) => [key(r), r])), now = new Map(b.rows.map((r) => [key(r), r]));
  const both = (r) => /OK|PARTIAL/.test(ok(a, r.shop) ?? '') && /OK|PARTIAL/.test(ok(b, r.shop) ?? '');
  const full = (r) => ok(a, r.shop) === 'OK' && ok(b, r.shop) === 'OK';
  const changed = [...now].filter(([k, r]) => was.has(k) && was.get(k).price !== r.price).map(([k, r]) => ({ ...r, was: was.get(k).price, pct: Math.round((r.price / was.get(k).price - 1) * 100) }));
  return { from: a.date, to: b.date, up: changed.filter((r) => r.price > r.was), down: changed.filter((r) => r.price < r.was),
    added: [...now].filter(([k, r]) => !was.has(k) && full(r)).map(([, r]) => r), gone: [...was].filter(([k, r]) => !now.has(k) && full(r)).map(([, r]) => r),
    skipped: [...new Set([...a.shops, ...b.shops].map((s) => s.name))].filter((n) => !both({ shop: n }) || !full({ shop: n })) };
}

function compare(snap, own, min) {
  const cur = own.currency ?? 'GEL', theirs = snap.rows.filter((r) => r.currency === cur && r.stock !== false), odd = snap.rows.filter((r) => r.currency !== cur).length;
  const mine = own.items.map((x) => ({ ...x, ...classify(x.name, [], {}), ...(x.kind && { kind: x.kind }), ...(x.material && { material: x.material }) }));
  const groups = new Map();
  for (const r of theirs) { const k = r.kind + '|' + (r.material ?? ''); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const lines = [...groups].map(([k, rs]) => { const [kind, material] = k.split('|'), s = sorted(rs.map((r) => r.price)); return { kind, material, n: s.length, shops: new Set(rs.map((r) => r.shop)).size, low: at(s, 0.25), mid: at(s, 0.5), high: at(s, 0.75), min: s[0], max: s.at(-1), sale: rs.filter((r) => r.old).length }; }).sort((a, b) => b.n - a.n);
  const place = mine.map((x) => {
    // like with like only: a leather bracelet says nothing next to silver ones
    if (x.kind === 'other' || !x.material) return { ...x, n: 0, verdict: null, why: x.kind === 'other' ? 'ტიპი უცნობია' : 'მასალა არ წერია' };
    const rs = theirs.filter((r) => r.kind === x.kind && r.material === x.material);
    if (rs.length < min) return { ...x, n: rs.length, verdict: null, why: 'ცოტაა შესადარებლად' };
    const s = sorted(rs.map((r) => r.price)), below = s.filter((p) => p < x.price).length + s.filter((p) => p === x.price).length / 2;
    const near = rs.filter((r) => Math.abs(r.price / x.price - 1) <= 0.15).sort((a, b) => Math.abs(a.price - x.price) - Math.abs(b.price - x.price)).slice(0, 2);
    return { ...x, n: s.length, shops: new Set(rs.map((r) => r.shop)).size, mid: at(s, 0.5), low: at(s, 0.25), high: at(s, 0.75), share: Math.round(below / s.length * 100), verdict: x.price < at(s, 0.25) ? 'low' : x.price > at(s, 0.75) ? 'high' : 'middle', near };
  });
  return { currency: cur, date: snap.date, source: own.source ?? '', lines, place, odd };
}

const cmd = args._[0];
if (cmd === 'try') {
  const url = args._[1] ?? fail('try URL');
  const s = await visit({ name: new URL(url).host, url, ...(typeof args.sign === 'string' && { sign: args.sign }), ...(typeof args.product === 'string' && { product: args.product }) }, Number(args.pages) || 1);
  console.log(`${s.name}: ${s.status}${s.kind ? ' (' + s.kind + ')' : ''}, ${s.n} products${s.why ? '. ' + s.why : ''}`);
  for (const r of s.rows.slice(0, Number(args.show) || 8)) console.log(`  ${money(r.price)}${r.to ? '–' + money(r.to) : ''} ${r.currency}${r.old ? ` (was ${money(r.old)})` : ''} | ${label(r.kind, r.material)} | ${r.name}`);
  process.exitCode = s.n ? 0 : 1;
} else if (cmd === 'read') {
  const cfg = readJson(args.shops ?? fail('read --shops shops.json --out FOLDER')), dir = args.out ?? 'prices';
  const shops = cfg.shops.filter((s) => !s.off && (!args.only || args.only.split(',').includes(s.name)));
  if (!shops.length) fail('no shops to read');
  // Shopify shops share one limit for a visitor, so they are read one after another; the rest in parallel
  let line = Promise.resolve();
  const got = await Promise.all(shops.map((s) => { const go = () => visit(s, Number(args.pages) || 10); return s.type === 'shopify' ? (line = line.then(go)) : go(); }));
  for (const s of got) console.log(`${s.status.padEnd(8)} ${String(s.n).padStart(4)}  ${s.name}${s.why ? '  (' + s.why + ')' : ''}`);
  const d = new Date(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const f = path.join(dir, date + '.json'), before = fs.existsSync(f) ? readJson(f) : { shops: [], rows: [] };
  // a second run on the same day adds to it; a shop that failed now keeps what was read earlier today
  const fresh = got.filter((s) => s.n || !before.shops.some((b) => b.name === s.name && b.n)), names = new Set(fresh.map((s) => s.name));
  const snap = { date, shops: [...before.shops.filter((s) => !names.has(s.name)), ...fresh.map(({ rows, ...s }) => s)], rows: [...before.rows.filter((r) => !names.has(r.shop)), ...fresh.flatMap((s) => s.rows)] };
  if (!snap.rows.length) fail('nothing was read, no snapshot written');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(snap, null, 1)); console.log(`wrote ${f} (${snap.rows.length} products)`);
} else if (cmd === 'diff') {
  let [a, b] = [args._[1], args._[2]];
  if (a && !b && fs.existsSync(a) && fs.statSync(a).isDirectory()) { const l = latest(a); if (l.length < 2) { console.log('Only one snapshot so far: nothing to compare yet.'); process.exit(0); } [a, b] = l.slice(-2).map((f) => path.join(args._[1], f)); }
  const d = diff(snapOf(a), snapOf(b)), max = Number(args.show) || 25;
  if (args.json) console.log(JSON.stringify(d));
  else {
    const part = (t, rs, f) => (rs.length ? `\n**${t}: ${rs.length}**\n` + rs.slice(0, max).map(f).join('\n') + (rs.length > max ? `\n- … ${rs.length - max} more` : '') : '');
    const li = (r) => `- ${r.shop}: [${cell(r.name)}](${r.url}) ${money(r.price)} ${r.currency}`;
    emit([`Changes ${d.from} → ${d.to}`, part('გაიაფდა / cheaper', d.down, (r) => `${li(r)}, was ${money(r.was)} (${r.pct}%)`), part('გაძვირდა / dearer', d.up, (r) => `${li(r)}, was ${money(r.was)} (+${r.pct}%)`), part('ახალი / new', d.added, li), part('აღარ არის / gone', d.gone, li),
      !d.down.length && !d.up.length && !d.added.length && !d.gone.length ? '\nNothing changed.' : '', d.skipped.length ? `\nNot fully compared (not read completely both times): ${d.skipped.join(', ')}` : ''].filter(Boolean).join('\n'));
  }
} else if (cmd === 'compare') {
  const own = args.own ? readJson(args.own) : { items: [] }, min = Number(args.min) || 8, c = compare(snapOf(args._[1]), own, min);
  if (args.json) console.log(JSON.stringify(c));
  else {
    const V = { low: 'დაბალი', middle: 'შუაში', high: 'მაღალი' };
    const small = c.lines.filter((l) => l.n < min).reduce((n, l) => n + l.n, 0);
    emit([`## ბაზარი / market, ${c.date}, ${c.currency}\n`, table(['რა', 'ცალი', 'მაღაზია', 'ნახევარი ჯდება', 'შუა ფასი', 'ყველაზე იაფი–ძვირი', 'ფასდაკლებით'], c.lines.filter((l) => l.n >= min).map((l) => [label(l.kind, l.material), l.n, l.shops, `${money(l.low)}–${money(l.high)}`, money(l.mid), `${money(l.min)}–${money(l.max)}`, l.sale])),
      small ? `\n${small} products are in groups smaller than ${min} and are not shown.` : '',
      c.place.length ? `\n## ჩვენი / ours${c.source ? ': ' + c.source : ''}, ${c.place.length}\n\n` + table(['ჩვენი ნივთი', 'ფასი', 'შუა ფასი ბაზარზე', 'ადგილი', 'ბაზრის რამდენი % უფრო იაფია', 'რასთან შევადარეთ'], c.place.map((p) => [cell(p.name), money(p.price), p.mid ? money(p.mid) : '–', p.verdict ? V[p.verdict] : p.why, p.verdict ? p.share + '%' : '–', p.verdict ? `${p.n} (${label(p.kind, p.material)}; მაღაზია: ${p.shops})` : `${p.n}`])) : '',
      c.odd ? `\n${c.odd} products are in another currency and were left out.` : ''].filter(Boolean).join('\n'));
  }
} else if (cmd === 'csv') {
  const s = snapOf(args._[1]), q = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+@-])/, "'$1")}"`, f = typeof args.out === 'string' ? args.out : 'prices.csv';
  fs.writeFileSync(f, '\uFEFF' + [['shop', 'name', 'kind', 'material', 'price', 'to', 'old', 'currency', 'url', 'date'].join(','), ...s.rows.map((r) => [q(r.shop), q(r.name), r.kind, r.material ?? '', r.price, r.to ?? '', r.old ?? '', r.currency, q(r.url), s.date].join(','))].join('\r\n')); console.log(`wrote ${f} (${s.rows.length} rows)`);
} else console.log(`price-scout
  try URL [--sign n] [--product REGEX]         can this shop be read? shows 8 products
  read --shops shops.json --out FOLDER         read all shops, write FOLDER/DATE.json  (--only NAME, --pages 10)
  diff FOLDER | OLD.json NEW.json              cheaper, dearer, new, gone  (--json, --md FILE)
  compare FOLDER --own own.json                market by kind and material, and where our prices stand  (--min 8, --json, --md FILE)
  csv FOLDER --out prices.csv                  for Excel`);
