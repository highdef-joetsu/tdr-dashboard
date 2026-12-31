#!/usr/bin/env node
// 公開される HTML・CSS・JS・PHP の説明コメントを数える・消す・止める。使い方は --help か README.md。
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const acorn = await import(existsSync(join(HERE, 'acorn.mjs')) ? join(HERE, 'acorn.mjs') : 'acorn');

const HELP = `使い方:
  comments.mjs check <フォルダかファイル>...   説明コメントがあれば一覧を出して終了コード1
  comments.mjs strip <フォルダかファイル>...   説明コメントを消し、消した内容を標準出力へ（md）
  comments.mjs live  <URL>...                 公開中のページと、そこで読むCSS/JSを点検
  --skip <正規表現>  対象から外すパス（vendor・node_modules・*.min.* は常に外す）
残してよいのは節の見出し（// --- 予約フォーム --- など）・ライセンス表記・差し込み用の目印だけ。`;

const SKIP = /(^|\/)(node_modules|vendor|\.git|\.wrangler)(\/|$)|(^|\/)public-comments\/|\.min\.(js|css|mjs)$/;
const DECO = '\\s=\\-*#─━═—~';
const trimDeco = (s) => s.replace(new RegExp(`^[${DECO}]+|[${DECO}]+$`, 'g'), '').replace(/\s+/g, ' ');

export function allowed(raw) {
  const r = raw.trim();
  if (/^!|@license|@preserve|^\[if |^<!\[endif|sourceMappingURL/i.test(r)) return true;
  const t = trimDeco(r);
  if (t.length > 45) return false;
  if (/[。→]|TODO|FIXME|\.(js|php|css|astro|ts|md|py)\b|\.$/i.test(t)) return false;
  if (/^[=\-#─━═]{2,}/.test(r)) return true;
  if (/[（(][^）)]*[ぁ-ん]/.test(t)) return false;
  return !/、|[はをへ]/.test(t);
}

const blank = (s) => s.replace(/[^\n]/g, ' ');
// PHPの部分を同じ長さの識別子に置き換え、位置を保ったまま外側だけを読む
const maskPhp = (s) => s.replace(/<\?(?:php\b|=)[\s\S]*?(?:\?>|$)/g, (m) => m.replace(/[^\n]/g, '_'));

const cssC = (s, o) => {
  const out = []; let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") { i++; while (i < s.length && s[i] !== c && s[i] !== '\n') i += s[i] === '\\' ? 2 : 1; i++; }
    else if (c === '/' && s[i + 1] === '*') { let e = s.indexOf('*/', i + 2); e = e < 0 ? s.length : e + 2; out.push({ a: o + i, b: o + e, t: s.slice(i + 2, e - 2), k: 'css' }); i = e; }
    else i++;
  }
  return out;
};
const jsC = (s, o) => {
  const parse = (sourceType) => { const out = []; acorn.parse(s, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, onComment: (_b, t, a, b) => out.push({ a: o + a, b: o + b, t, k: 'js' }) }); return out; };
  try { return parse('module'); } catch { return parse('script'); }
};
function htmlC(s) {
  const out = []; const re = /<!--([\s\S]*?)-->|<(script|style)\b([^>]*)>/gi; let m;
  while ((m = re.exec(s))) {
    if (!m[2]) { out.push({ a: m.index, b: re.lastIndex, t: m[1], k: 'html' }); continue; }
    const tag = m[2].toLowerCase(); const st = re.lastIndex;
    const e = s.toLowerCase().indexOf(`</${tag}`, st); const en = e < 0 ? s.length : e; const body = s.slice(st, en);
    if (tag === 'style') out.push(...cssC(body, st));
    else if (!/type\s*=\s*["']?(application\/(ld\+)?json|text\/(template|html))/i.test(m[3]) && body.trim()) out.push(...jsC(body, st));
    re.lastIndex = en;
  }
  return out;
}
export function comments(name, src) {
  if (/\.css$/.test(name)) return cssC(src, 0);
  if (/\.m?js$/.test(name)) return jsC(src, 0);
  if (/\.php$/.test(name)) return htmlC(maskPhp(src)).map((c) => ({ ...c, t: src.slice(c.a, c.b).replace(/^(<!--|\/\*|\/\/)|(-->|\*\/)$/g, '') }));
  return htmlC(src);
}

function files(args, skip) {
  const out = [];
  const walk = (p) => {
    if (SKIP.test(p) || (skip && skip.test(p))) return;
    if (statSync(p).isDirectory()) readdirSync(p).forEach((f) => walk(join(p, f)));
    else if (/\.(html?|css|m?js|php)$/.test(p)) out.push(p);
  };
  args.forEach(walk); return out;
}
export function strip(src, list) {
  let s = src;
  for (const c of [...list].sort((x, y) => y.a - x.a)) {
    let { a, b } = c;
    const ls = s.lastIndexOf('\n', a - 1) + 1; let le = s.indexOf('\n', b); if (le < 0) le = s.length;
    const pre = s.slice(ls, a); const post = s.slice(b, le);
    if (!pre.trim() && !post.trim()) { a = ls; b = Math.min(le + 1, s.length); s = s.slice(0, a) + s.slice(b); }
    else if (!post.trim()) s = s.slice(0, a).replace(/[ \t]+$/, '') + s.slice(b);
    else if (!pre.trim()) s = s.slice(0, a) + s.slice(b).replace(/^[ \t]+/, '');
    else s = s.slice(0, a) + (/\w$/.test(pre) && /^\w/.test(post) ? ' ' : '') + s.slice(b);
  }
  return s;
}

async function live(urls) {
  let bad = 0, fail = 0;
  const get = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); return { s: r.status, u: r.url, t: await r.text(), c: r.headers.get('content-type') || '' }; };
  await Promise.all(urls.map(async (u) => { try {
    const p = await get(u); const hit = [];
    const scan = (n, t) => comments(n, t).filter((c) => !allowed(c.t)).forEach((c) => hit.push(`${n}: ${c.t.trim().replace(/\s+/g, ' ').slice(0, 80)}`));
    if (p.s !== 200) { fail++; console.log(`読めない ${u} (${p.s})`); return; }
    scan('page.html', p.t);
    const own = (x) => new URL(x).host === new URL(p.u).host && !SKIP.test(new URL(x).pathname);
    const refs = [...new Set([...p.t.matchAll(/(?:src|href)=["']([^"']+\.(?:css|m?js)(?:\?[^"']*)?)["']/g)].map((m) => new URL(m[1].replace(/&amp;/g, '&'), p.u).href))].filter(own);
    for (const x of refs) { const r = await get(x); if (r.s !== 200) { fail++; console.log(`読めない ${x} (${r.s})`); } else scan(new URL(x).pathname, r.t); }
    if (hit.length) { bad++; console.log(`説明コメント ${hit.length}件 ${u}\n  例: ${hit[0]}`); }
  } catch (e) { fail++; console.log(`点検できない ${u} (${e.message})`); } }));
  if (!bad && !fail) console.log(`OK 公開中の${urls.length}サイトに説明コメントなし`);
  process.exit(bad || fail ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === (await import('node:fs')).realpathSync(process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2); let skip; const args = [];
  while (rest.length) { const a = rest.shift(); if (a === '--skip') skip = new RegExp(rest.shift()); else args.push(a); }
  if (!['check', 'strip', 'live'].includes(cmd) || !args.length) { console.log(HELP); process.exit(cmd === '--help' ? 0 : 2); }
  if (cmd === 'live') await live(args);
  const list = files(args, skip); if (!list.length) { console.error('対象のファイルが無い'); process.exit(2); }
  let n = 0, err = 0;
  for (const f of list) {
    const src = readFileSync(f, 'utf8'); let c;
    try { c = comments(f, src).filter((x) => !allowed(x.t)); } catch (e) { err++; console.error(`読み解けない: ${f} ${e.message}`); continue; }
    if (!c.length) continue; n += c.length;
    const line = (a) => src.slice(0, a).split('\n').length;
    if (cmd === 'check') c.forEach((x) => console.log(`${relative('.', f)}:${line(x.a)} ${x.t.trim().replace(/\s+/g, ' ').slice(0, 110)}`));
    else {
      console.log(`\n### ${relative('.', f)}（${c.length}件）\n`);
      c.forEach((x) => { const nx = src.slice(x.b).split('\n').map((l) => l.trim()).find((l) => l && !/^(\/\/|\/\*|\*|<!--)/.test(l)) || ''; console.log(`- L${line(x.a)}｜直後の行: \`${nx.slice(0, 90).replace(/`/g, "'")}\`\n  ${x.t.trim().split('\n').map((l) => l.trim().replace(/^\* ?/, '')).join('\n  ')}`); });
      writeFileSync(f, strip(src, c));
    }
  }
  console.error(`${cmd === 'check' ? '説明コメント' : '消した説明コメント'} ${n}件 / ${list.length}ファイル${err ? ` / 読み解けない ${err}件` : ''}`);
  process.exit(err || (cmd === 'check' && n) ? 1 : 0);
}
