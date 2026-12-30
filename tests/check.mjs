// Offline checks. Run: node tests/check.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { woo, shopify, jsonLd, listing, classify, toNumber } from '../scripts/read.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)), S = path.join(here, '../scripts/scout.mjs');
let n = 0; const t = async (name, f) => { await f(); n++; console.log('ok  ' + name); };

await t('numbers', () => { for (const [a, b] of [['1 234,50', 1234.5], ['1,234.50', 1234.5], ['1.234', 1234], ['95.00', 95], ['34,30', 34.3], ['250', 250], ['12 000', 12000]]) assert.equal(toNumber(a), b, a); });
const wooRow = (p) => ({ name: 'A &#8220;b&#8221; &ndash; c', permalink: 'u', categories: [], prices: { currency_code: 'GEL', currency_minor_unit: 2, price_range: null, ...p } });
await t('woo: plain, sale, variable, zero decimals, no price', () => {
  assert.deepEqual(woo([wooRow({ price: '27965', regular_price: '32900' })])[0], { name: 'A “b” – c', price: 279.65, old: 329, currency: 'GEL', url: 'u', cats: [], stock: true });
  assert.equal(woo([wooRow({ price: '100', regular_price: '100' })])[0].old, undefined);
  const v = woo([wooRow({ price: '4900', regular_price: '4900', price_range: { min_amount: '4900', max_amount: '7900' } })])[0]; assert.deepEqual([v.price, v.to], [49, 79]);
  assert.equal(woo([wooRow({ price: '1500', regular_price: '1500', currency_minor_unit: 0 })])[0].price, 1500);
  assert.equal(woo([wooRow({ price: '', regular_price: '' })]).length, 0);
});
await t('shopify', () => { const r = shopify([{ title: 'Bag', handle: 'bag', product_type: 'Bags', variants: [{ price: '480.00', compare_at_price: '600.00', available: true }, { price: '550.00' }] }], 'https://x.ge', 'GEL')[0]; assert.deepEqual([r.price, r.to, r.old, r.url], [480, 550, 600, 'https://x.ge/products/bag']); });
await t('json-ld', () => { const r = jsonLd('<script type="application/ld+json">{"@graph":[{"@type":"Product","name":"Ring","offers":{"price":"120","priceCurrency":"GEL","url":"/r"}}]}</script>', 'https://x.ge/')[0]; assert.deepEqual([r.name, r.price, r.url], ['Ring', 120, 'https://x.ge/r']); });
const lari = `<a href="/product/5"><img src=x alt="ბეჭედი"></a><h6><a href="/product/5">ვერცხლის ბეჭედი</a></h6><span class="price"> 200<span class="lari">n</span></span><a href="/product/6">ვერცხლის საყურე</a> <span>1 250<span class="lari">n</span></span><a href="/about">5 nights</a>`;
await t('page: lari drawn as the letter n', () => { const r = listing(lari, 'https://x.ge/products', { sign: 'n', product: 'product/\\d+$' }); assert.deepEqual(r.map((x) => [x.name, x.price]), [['ვერცხლის ბეჭედი', 200], ['ვერცხლის საყურე', 1250]]); assert.equal(listing(lari, 'https://x.ge/products').length, 0); });
await t('page: struck old price, both orders, entity sign', () => {
  const r = listing(`<a href='p?i=1'><img alt='x y'></a><a href='p?i=1'>ბრელოკი</a><span><b> 25.00&#8382;</b> <span style="text-decoration: line-through; color:#8"> 35.00&#8382;</span></span><a href='p?i=2'>ჩანთა</a><del>₾380</del><ins>₾266</ins>`, 'https://x.ge/');
  assert.deepEqual(r.map((x) => [x.name, x.price, x.old]), [['ბრელოკი', 25, 35], ['ჩანთა', 266, 380]]);
});
await t('page without prices gives nothing', () => assert.equal(listing('<a href="/x">About us</a> since 2015, 14 days', 'https://x.ge/').length, 0));
await t('kinds and materials', () => {
  for (const [name, kind, material] of [['ვერცხლის ბეჭედი მარგალიტით', 'ring', 'silver'], ['ტყავის საბარათე – ვერცხლისფერი', 'cardholder', 'leather'], ['საფულე ღილაკით, ქამარი და გასაღების საკიდი', 'set', null], ['საბარათე საფულე', 'cardholder', null], ['Leather wallet for men', 'wallet', 'leather'], ['Earrings with pearls', 'earrings', null], ['Серебряное кольцо', 'ring', 'silver'], ['მოოქროვილი ვერცხლის ყელსაბამი', 'necklace', 'silver'], ['ვერცხლის სამკაული ოქროს დეტალებით', 'other', 'silver'], ['200 ლარიანი სასაჩუქრე ვაუჩერი', 'voucher', null], ['ტყავის საპასპორტე', 'passport', 'leather'], ['Handbag', 'bag', null], ['სამგზავრო ჩანთის ბეიჯი/(Luggage Tag)', 'tag', null], ['ტყავის ქამრები', 'belt', 'leather']]) assert.deepEqual(classify(name), { kind, material }, name);
  assert.equal(classify('Lala', ['ჩანთები'], { material: { bag: 'leather' } }).material, 'leather');
});

// a small shop on this computer: robots, refusal, "come back later", pages
const seen = []; let limited = 0;
const srv = http.createServer((q, a) => {
  seen.push(q.url); const send = (c, b, h = {}) => { a.writeHead(c, { 'content-type': 'text/html', ...h }); a.end(b); };
  if (q.url === '/robots.txt') return send(200, 'User-agent: *\nDisallow: /secret\nDisallow: /wp-json\nAllow: /', { 'content-type': 'text/plain' });
  if (q.url === '/list') return send(200, '<a href="/p/1">ვერცხლის ბეჭედი</a> 100 ₾ <a href="/list?page=2">2</a>');
  if (q.url === '/list?page=2') return send(200, '<a href="/p/2">ვერცხლის საყურე</a> 60 ₾ <a href="/list?page=2">2</a>');
  if (q.url === '/busy') return limited++ ? send(200, '<a href="/p/9">ქამარი</a> 90 ₾') : send(429, 'wait', { 'retry-after': '1' });
  if (q.url === '/no') return send(403, 'no');
  return send(404, 'none');
}).listen(0); await new Promise((r) => srv.once('listening', r));
const at = 'http://127.0.0.1:' + srv.address().port, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-'));
const run = (...a) => new Promise((ok) => { const p = spawn(process.execPath, [S, ...a]); let o = ''; p.stdout.on('data', (d) => o += d); p.stderr.on('data', (d) => o += d); p.on('close', (code) => ok({ code, o })); });
const shops = path.join(dir, 'shops.json'), out = path.join(dir, 'snap');
fs.writeFileSync(shops, JSON.stringify({ shops: ['list', 'secret', 'busy', 'no', 'empty'].map((x) => ({ name: x, url: `${at}/${x}`, delay: 5 })) }));
await t('reading: pages, robots, refusal, later', async () => {
  const r = await run('read', '--shops', shops, '--out', out);
  assert.match(r.o, /OK +2 +list/); assert.match(r.o, /NOT READ +0 +secret +\(robots/); assert.match(r.o, /OK +1 +busy/); assert.match(r.o, /NOT READ +0 +no +\(the shop refuses.*403/); assert.match(r.o, /NOT READ +0 +empty/);
  assert.ok(!seen.some((u) => u.startsWith('/secret') || u.startsWith('/wp-json')), 'robots.txt was not obeyed');
});
await t('second run the same day keeps earlier shops', async () => { await run('read', '--shops', shops, '--out', out, '--only', 'list'); const s = JSON.parse(fs.readFileSync(path.join(out, fs.readdirSync(out)[0]))); assert.equal(s.rows.length, 3); assert.equal(s.shops.length, 5); });
await t('diff: cheaper, dearer, new, gone, and silence about shops not read', async () => {
  const row = (shop, i, price) => ({ shop, name: 'N' + i, price, currency: 'GEL', url: shop + i }), st = (a, b) => [{ name: 'A', status: a, n: 1 }, { name: 'B', status: b, n: 1 }];
  const w = (f, o) => { fs.writeFileSync(path.join(dir, f), JSON.stringify(o)); return path.join(dir, f); };
  const a = w('a.json', { date: '2026-01-01', shops: st('OK', 'OK'), rows: [row('A', 1, 100), row('A', 2, 50), row('A', 3, 10), row('B', 1, 5)] });
  const b = w('b.json', { date: '2026-01-08', shops: st('OK', 'NOT READ'), rows: [row('A', 1, 80), row('A', 2, 60), row('A', 4, 7)] });
  const d = JSON.parse((await run('diff', a, b, '--json')).o); assert.deepEqual([d.down.map((x) => x.pct), d.up.map((x) => x.pct), d.added.length, d.gone.map((x) => x.name), d.skipped], [[-20], [20], 1, ['N3'], ['B']]);
});
await t('compare: like with like, and no verdict on few', async () => {
  const rows = [100, 120, 140, 160, 180, 200, 220, 240].map((p, i) => ({ shop: 'A', name: 'x', url: '' + i, price: p, currency: 'GEL', kind: 'ring', material: 'silver' }));
  fs.writeFileSync(path.join(dir, 's.json'), JSON.stringify({ date: 'd', shops: [], rows })); fs.writeFileSync(path.join(dir, 'o.json'), JSON.stringify({ items: [{ name: 'ვერცხლის ბეჭედი', price: 90 }, { name: 'ტყავის სამაჯური', price: 50 }, { name: 'შავი ბეჭედი', price: 35 }] }));
  const c = JSON.parse((await run('compare', path.join(dir, 's.json'), '--own', path.join(dir, 'o.json'), '--json')).o); assert.deepEqual(c.place.map((p) => p.verdict), ['low', null, null]); assert.equal(c.place[0].mid, 170); assert.equal(c.place[0].share, 0);
});
srv.close(); fs.rmSync(dir, { recursive: true, force: true }); console.log(`${n} checks passed`);
