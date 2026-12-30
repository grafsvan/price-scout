// Turn shop pages into rows: { name, price, old, url, cats }. Pure functions, tested offline.
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', hellip: '…' };
export const decode = (s) => String(s ?? '').replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === '#'
  ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m);
export const clean = (s) => decode(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// "1 234,50" "1,234.50" "1.234" "1,234" "95.00" -> number
export function toNumber(text) {
  let s = String(text).replace(/[\s\u00a0\u202f']/g, '');
  const m = s.match(/([.,])(\d+)$/);
  if (m && m[2].length !== 3) s = s.slice(0, -m[0].length).replace(/[.,]/g, '') + '.' + m[2];
  else s = s.replace(/[.,]/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export const CURRENCY = { '₾': 'GEL', gel: 'GEL', 'ლარი': 'GEL', 'ლ': 'GEL', '€': 'EUR', eur: 'EUR', '$': 'USD', usd: 'USD', '₺': 'TRY', '₽': 'RUB', '£': 'GBP' };

export function woo(list) {
  return list.map((p) => {
    const q = p.prices ?? {}, div = 10 ** (q.currency_minor_unit ?? 2), n = (v) => (v === '' || v == null ? null : Number(v) / div);
    const from = n(q.price_range?.min_amount) ?? n(q.price), to = n(q.price_range?.max_amount), old = n(q.regular_price);
    return { name: clean(p.name), price: from, ...(to > from && { to }), ...(old > from && !q.price_range && { old }),
      currency: q.currency_code, url: p.permalink, cats: (p.categories ?? []).map((c) => clean(c.name)), stock: p.is_in_stock !== false };
  }).filter((r) => r.price > 0);
}

export function shopify(list, origin, currency) {
  return list.map((p) => {
    const v = p.variants ?? [], ps = v.map((x) => Number(x.price)).filter((x) => x > 0), from = Math.min(...ps), to = Math.max(...ps);
    const old = Math.max(0, ...v.filter((x) => Number(x.price) === from).map((x) => Number(x.compare_at_price) || 0));
    return { name: clean(p.title), price: from, ...(to > from && { to }), ...(old > from && { old }), currency,
      url: `${origin}/products/${p.handle}`, cats: [p.product_type].filter(Boolean), stock: v.some((x) => x.available !== false) };
  }).filter((r) => Number.isFinite(r.price));
}

export function jsonLd(html, base) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object') return;
    if ([].concat(o['@type'] ?? []).some((t) => /^Product(Group)?$/.test(t)) && o.offers) {
      const f = [].concat(o.offers).flatMap((x) => x.offers ?? x), ps = f.map((x) => Number(x.price ?? x.lowPrice ?? x.priceSpecification?.price)).filter((x) => x > 0);
      if (ps.length) {
        const from = Math.min(...ps), to = Math.max(...ps), u = o.url ?? f[0].url;
        out.push({ name: clean(o.name), price: from, ...(to > from && { to }), currency: f[0].priceCurrency ?? f[0].priceSpecification?.priceCurrency,
          url: u ? new URL(u, base).href : base, cats: [clean(o.category ?? '')].filter(Boolean), stock: !/OutOfStock|SoldOut/.test(f[0].availability ?? '') });
        return;
      }
    }
    Object.values(o).forEach(walk);
  };
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) { try { walk(JSON.parse(m[1].trim())); } catch { /* broken block */ } }
  return out;
}

// Plain listing pages: a product link, then its price. `sign` is an extra currency mark (some shops draw the lari with a font, as the letter "n").
export function listing(html, base, { sign, product } = {}) {
  const host = new URL(base).host.replace(/^www\./, '');
  const marks = [...Object.keys(CURRENCY), ...(sign ? [sign] : [])].map((s) => s.replace(/[$.*+?^()|[\]\\]/g, '\\$&') + (/^[a-z]+$/i.test(s) ? '(?![a-z])' : '')).join('|');
  const num = '\\d{1,3}(?:[ \\u00a0,.]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?';
  const price = new RegExp(`(?:(${marks})\\s*(${num}))|(?:(${num})\\s*(${marks}))`, 'gi');
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg|select)\b[\s\S]*?<\/\1>/gi, '');
  // 1. flatten to pieces of text, each with the link it is in and whether it is struck through
  const pieces = []; const stack = []; let link = null;
  for (const t of body.matchAll(/<(\/?)([a-z0-9]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/gi)) {
    if (t[4] !== undefined) { const s = decode(t[4]).replace(/\s+/g, ' '); if (s.trim()) pieces.push({ s: s.trim(), link, struck: stack.some((x) => x.struck) }); continue; }
    const tag = t[2].toLowerCase(), attr = t[3] ?? '';
    if (tag === 'a') {
      if (t[1]) { link = null; continue; }
      const h = attr.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      link = null;
      if (h) try { const u = new URL(decode(h[1] ?? h[2]), base); u.hash = ''; if (u.host.replace(/^www\./, '') === host && /^http/.test(u.protocol)) link = u.href; } catch { /* odd link */ }
    } else if (tag === 'img') { const a = attr.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i); if (a && link && clean(a[1] ?? a[2])) pieces.push({ s: clean(a[1] ?? a[2]), link, alt: true }); }
    else if (/^(br|input|hr|meta|link|source|wbr)$/.test(tag) || /\/\s*$/.test(attr)) continue;
    else if (t[1]) { const i = stack.findLastIndex((x) => x.tag === tag); if (i >= 0) stack.length = i; }
    else stack.push({ tag, struck: tag === 'del' || tag === 's' || tag === 'strike' || /line-through|class\s*=\s*["'][^"']*\b(old-?price|price-?old|was-?price|compare)/i.test(attr) });
  }
  // 2. walk: the last product link with words owns the prices after it
  const rows = new Map(); let cur = null;
  const isProduct = (u) => (product ? new RegExp(product).test(u) : true);
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    // a price can be split over pieces: "200" + "n"
    let text = p.s;
    if (/\d$/.test(text) && pieces[i + 1] && new RegExp(`^(${marks})$`, 'i').test(pieces[i + 1].s)) { text += ' ' + pieces[i + 1].s; i++; }
    const found = [...text.matchAll(price)];
    if (p.link && isProduct(p.link)) {
      const words = text.replace(price, '').replace(/[-−]?\d+\s*%/g, '').trim();
      if (!cur || cur.url !== p.link) cur = { url: p.link, name: '', alt: '', now: [], old: [] };
      if (/\p{L}{2}/u.test(words)) { if (p.alt) cur.alt ||= words; else if (words.length > cur.name.length && !cur.now.length) cur.name = words; }
    }
    if (!cur) continue;
    for (const m of found) {
      const n = toNumber(m[2] ?? m[3]), mark = (m[1] ?? m[4]).toLowerCase();
      if (n > 0) (p.struck ? cur.old : cur.now).push({ n, c: CURRENCY[mark] ?? 'GEL' });
    }
    if (found.length && (cur.name || cur.alt) && !rows.has(cur.url)) rows.set(cur.url, cur);
  }
  return [...rows.values()].filter((r) => r.now.length).map((r) => {
    const ns = r.now.slice(0, 2).map((x) => x.n), from = Math.min(...ns), old = r.old[0]?.n;
    return { name: r.name || r.alt, price: from, ...(old > from && { old }), currency: r.now[0].c, url: r.url, cats: [], stock: true };
  });
}

// What is it, and what is it made of. The name decides; the shop's own categories help when the name is silent.
const KINDS = [
  ['voucher', /ვაუჩერ|სასაჩუქრე ბარათ|gift ?card|voucher|сертификат/i],
  ['tag', /ბეიჯი|luggage ?tag|бирк/i],
  ['cardholder', /საბარათე|ბარათების|card ?holder|визитниц|картхолдер/i],
  ['keyring', /ბრელ|გასაღების|key ?(ring|chain)|брелок/i],
  ['earrings', /საყურ|earring|серьг|серёж|сереж/i],
  ['ring', /ბეჭ[ეd]?დ|(?<![a-z])rings?(?![a-z])|кольц|перст/i],
  ['necklace', /ყელსაბამ|კულონ|ყელის|necklace|pendant|колье|кулон|ожерель|подвеск/i],
  ['bracelet', /სამაჯურ|bracelet|браслет/i],
  ['brooch', /ბროშ|გულსაბნევ|ბრინჯაოს პერ|brooch|брош/i],
  ['wallet', /საფულ|wallet|purse|кошел|портмоне/i],
  ['bag', /ჩანთ|კლატჩ|ზურგჩანთ|(?<![a-z])(hand|back)?bags?(?![a-z])|clutch|сумк|рюкзак|клатч/i],
  ['passport', /საპასპორტე|passport|паспорт/i],
  ['scarf', /შარფ|scar(f|ves)|шарф|плат(ок|ки)/i],
  ['belt', /ქამ[აე]?რ|(?<![a-z])belts?(?![a-z])|ремень|ремн|пояс/i],
];
// silver before gold: a silver piece with gold details is a silver piece
const MATERIALS = [['silver', /ვერცხლ(?!ისფერ)|silver|серебр/i], ['gold', /ოქრო(?!ვ)|(?<![a-z])gold(?![a-z]|-plat)|золот/i], ['leather', /ტყავ|ზამშ|leather|suede|кож|замш/i], ['bronze', /ბრინჯაო|bronze|бронз/i], ['textile', /ტექსტილ|აბრეშუმ|textile|silk|ткан|шёлк|шелк/i]];
export function classify(name, cats = [], shop = {}) {
  const kinds = (t) => KINDS.filter(([, re]) => re.test(t)).map(([k]) => k);
  const isSet = /ნაკრებ|კომპლექტ|(?<![a-z])set(?![a-z])|набор|комплект/i.test(name);
  let k = kinds(name);
  if (k.includes('voucher')) return { kind: 'voucher', material: null };
  if (k.includes('tag')) return { kind: 'tag', material: null };
  if (isSet || k.length > 1 && !(k.length === 2 && k.includes('cardholder') && k.includes('wallet'))) k = ['set'];
  if (!k.length) { const c = [...new Set(cats.flatMap(kinds))]; if (c.length === 1) k = c; }
  const mat = (t) => MATERIALS.find(([, re]) => re.test(t))?.[0];
  const kind = k[0] ?? 'other', usual = shop.material; // "leather", or by kind: { "bag": "leather" }
  return { kind, material: mat(name) ?? mat(cats.join(' ')) ?? (typeof usual === 'object' ? usual?.[kind] : usual) ?? null };
}
