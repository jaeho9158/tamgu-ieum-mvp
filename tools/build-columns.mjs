// 연구랩 가이드 MDX(articles·guide·showcase) → columns.json. 의존성 없음(Node만).
// 사용: node tools/build-columns.mjs <content 폴더> [출력 파일=columns.json]
// 원문 문장은 그대로 두고, 마크다운(제목·목록·표·링크·강조·인용)만 HTML로 바꿈. 그 밖의 HTML·JSX는 이스케이프하거나 걷어 냄.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const SRC = process.argv[2];
const OUT = process.argv[3] || 'columns.json';
if (!SRC) { console.error('usage: node tools/build-columns.mjs <content dir> [out]'); process.exit(1); }
const KINDS = [['guide', 'guide'], ['articles', 'article'], ['showcase', 'showcase']];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// 머리말(YAML 일부): key: 값 / "문자열" / [배열] / 숫자·참거짓 / 아래 "- 항목" 목록
function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return [{}, text];
  const fm = {}; let listKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) { fm[listKey].push(val(item[1])); continue; }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    listKey = null;
    if (kv[2] === '') { fm[kv[1]] = []; listKey = kv[1]; } else fm[kv[1]] = val(kv[2]);
  }
  return [fm, text.slice(m[0].length)];
}
function val(v) {
  v = v.trim();
  if (/^\[.*\]$/.test(v) || /^".*"$/.test(v)) { try { return JSON.parse(v); } catch { /* 아래로 */ } }
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^-?\d+(\.\d+)?$/.test(v)) return +v;
  return v.replace(/^'(.*)'$/, '$1');
}

// 글 안 링크: http(s)는 새 창, 사이트 내부(/guide/x, /articles/x)는 ENGRAM 칼럼으로, 대상이 없거나 그 밖이면 글자만
let IDS = new Set();
function link(text, url) {
  const u = url.trim();
  if (/^https?:\/\//i.test(u)) return `<a href="${esc(u)}" target="_blank" rel="noopener">${text}</a>`;
  const m = u.match(/^\/(?:guide|articles|showcase)\/([\w-]+)/);
  if (m && IDS.has(m[1])) return `<a href="#column/${m[1]}">${text}</a>`;
  return text;
}
// 줄 안 서식: 먼저 전부 이스케이프한 뒤 코드·링크·강조만 태그로
function inline(raw) {
  const codes = [];
  let s = raw.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  const links = [];
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, t, u) => `\u0001${links.push([t, u]) - 1}\u0001`);
  s = esc(s);
  const fmt = (t) => t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  s = fmt(s);
  s = s.replace(/\u0001(\d+)\u0001/g, (_, i) => link(fmt(esc(links[i][0])), links[i][1]));
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[i])}</code>`);
}
function md2html(body) {
  const lines = body.replace(/\r/g, '').split('\n')
    .filter((l) => !/^\s*(import|export)\s/.test(l))                       // MDX import·export 줄
    .map((l) => l.replace(/<\/?[A-Z][\w.]*(\s[^<>]*)?\/?>/g, ''));        // JSX 컴포넌트 태그(내용 글자는 남김)
  const out = []; let i = 0;
  const isTable = (k) => /^\s*\|/.test(lines[k] || '') && /^\s*\|?\s*:?-{2,}/.test(lines[k + 1] || '');
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { const n = Math.min(6, m[1].length + 2); out.push(`<h${n}>${inline(m[2])}</h${n}>`); i++; continue; } // 글 제목이 h3라 본문 ##는 h4부터
    if (/^\s*(---|\*\*\*)\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (isTable(i)) {
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      const head = cells(lines[i]); i += 2; const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, k) => `<td data-label="${head[k] ? head[k].replace(/<[^>]+>/g, '') : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (/^\s*>/.test(l)) { const q = []; while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, '')); out.push(`<blockquote>${md2html(q.join('\n'))}</blockquote>`); continue; }
    if ((m = l.match(/^\s*([-*+]|\d+[.)])\s+/))) {
      const ol = /\d/.test(m[1]); const items = [];
      while (i < lines.length && (m = lines[i].match(/^\s*([-*+]|\d+[.)])\s+(.*)$/)) && /\d/.test(m[1]) === ol) {
        let t = m[2]; i++;
        while (i < lines.length && lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) t += ' ' + lines[i++].trim(); // 이어지는 줄
        items.push(`<li>${inline(t)}</li>`);
      }
      out.push(ol ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`); continue;
    }
    const p = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*>|\s*([-*+]|\d+[.)])\s|\s*(---|\*\*\*)\s*$)/.test(lines[i]) && !isTable(i)) p.push(lines[i++].trim());
    out.push(`<p>${inline(p.join(' '))}</p>`);
  }
  return out.join('');
}

const raw = KINDS.flatMap(([dir, kind]) => readdirSync(join(SRC, dir)).filter((f) => f.endsWith('.mdx')).sort().map((f) => {
  const [fm, body] = frontmatter(readFileSync(join(SRC, dir, f), 'utf8'));
  return { kind, file: f, fm, body };
}));
IDS = new Set(raw.map((x) => x.fm.slug));
const cols = raw.map(({ kind, file, fm, body }, n) => ({
  id: fm.slug, kind, order: typeof fm.order === 'number' ? fm.order : n, featured: !!fm.featured,
  title: fm.title, summary: fm.summary || fm.description || '', keywords: Array.isArray(fm.keywords) ? fm.keywords : [],
  relatedStage: fm.relatedStage || '', updated: fm.updated || fm.published || '', html: md2html(body),
}));

// 자체 점검
assert.equal(cols.length, 58, '58편');
assert.equal(new Set(cols.map((c) => c.id)).size, cols.length, 'slug 겹침 없음');
assert.ok(cols.every((c) => c.id && c.title && c.html), '빈 항목 없음');
assert.ok(cols.every((c) => !/<script|on\w+=|javascript:/i.test(c.html)), '위험한 HTML 없음');
assert.equal(md2html('<img src=x onerror=alert(1)> [a](javascript:void0) [b](https://ok.example) [c](/guide/none)'), '<p>&lt;img src=x onerror=alert(1)&gt; a <a href="https://ok.example" target="_blank" rel="noopener">b</a> c</p>');
writeFileSync(OUT, JSON.stringify({ src: '연구랩 가이드', built: new Date().toISOString().slice(0, 10), items: cols }));
console.log(`columns: ${cols.length} (guide ${cols.filter((c) => c.kind === 'guide').length}, article ${cols.filter((c) => c.kind === 'article').length}, showcase ${cols.filter((c) => c.kind === 'showcase').length}) → ${OUT}`);
