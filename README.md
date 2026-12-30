# price-scout

კონკურენტების ონლაინ მაღაზიების საჯარო ფასების წაკითხვა, დათარიღებული შენახვა, ცვლილებების პოვნა და შენს ფასებთან შედარება.

Reads public prices from online shops, keeps dated snapshots, shows what changed, and compares with your own prices.

## დაყენება / Install

Node.js 22+. სხვა არაფერი: არც გასაღები, არც გადასახადი. / Node.js 22+. No keys, no fees.

```
git clone https://github.com/grafsvan/price-scout ~/.claude/skills/price-scout
```

Windows PowerShell: `git clone https://github.com/grafsvan/price-scout "$HOME\.claude\skills\price-scout"`

მერე Claude Code-ში უბრალოდ დაწერე, რა გინდა. / Then just say what you want in Claude Code.

## გამოყენება ხელით / Use by hand

```
node scripts/scout.mjs try https://some-shop.example/
node scripts/scout.mjs read --shops examples/shops.json --out prices
node scripts/scout.mjs diff prices
node scripts/scout.mjs compare prices --own examples/own.json
node scripts/scout.mjs csv prices --out prices.csv
```

შემოწმება / Tests: `node tests/check.mjs`

## საზღვრები / Limits

- კითხულობს WooCommerce-ს, Shopify-ს, JSON-LD-ს და უბრალო გვერდებს. სკრიპტით დახატულ გვერდებს ვერ კითხულობს. / Reads WooCommerce, Shopify, JSON-LD and plain pages; not pages drawn by a script.
- robots.txt-ს და უარს პატივს სცემს და გვერდს არ უვლის. ზოგი Shopify მაღაზია უარს ამბობს. / Obeys robots.txt and refusals; some Shopify shops refuse.
- ფასი არ ამბობს, რამდენი იყიდება. / A price does not say what sells.
- შემოწმებულია მხოლოდ Windows-ზე. / Tested on Windows only.

MIT licence.
