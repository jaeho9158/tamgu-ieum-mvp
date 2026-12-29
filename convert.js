/* 탐구이음 보고서 → 마크다운 변환 (브라우저 안에서만 동작, 파일 내용은 기기 밖으로 보내지 않음)
   사용: const r = await TgConvert.toMarkdown(file)  →  {ok, md, format, warnings[], error?}
   pdf는 같은 출처의 vendor/pdfjs/(pdfjs-dist 4.10.38, SOURCE.txt에 sha256)를 처음 쓸 때 불러온다. 외부 요청 없음. */
(function () {
  'use strict';

  const PDFJS = new URL('vendor/pdfjs/', document.currentScript ? document.currentScript.src : location.href).href;
  const MAX_BYTES = 50 * 1024 * 1024;
  const MAX_OUT = 20 * 1024 * 1024; // 압축을 푼 총량 상한(압축폭탄 방어). 보고서 본문은 몇 MB를 넘지 않는다
  const MAX_PDF_PAGES = 300, PDF_TIMEOUT_MS = 60000;
  const TOO_BIG = '문서가 너무 커요. 압축을 풀면 크기가 지나치게 커지는 파일이에요. 원본을 다시 저장해 올려 주세요.';
  const LOSSY = '이미지·도형·수식과 복잡한 표(병합 셀 등)는 빠지거나 단순화될 수 있어요. 원본과 비교해 확인해 주세요.';
  const RESAVE = 'hwpx, docx, pdf 중 하나로 다시 저장해 올려 주세요.';

  class UserError extends Error {}
  const fail = (msg) => { throw new UserError(msg); };

  // ---------- 공통 ----------
  // 한글 본문은 압축 끝 뒤에 몇 바이트가 덧붙어 있어(실제 sample.hwp: 8바이트) 'junk' 오류만은 받아들인다
  // budget: {left} 한 파일 안에서 푼 바이트를 모두 합쳐 MAX_OUT을 넘으면 바로 멈춘다
  async function inflateRaw(bytes, budget) {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if ((budget.left -= value.length) < 0) { reader.cancel().catch(() => {}); fail(TOO_BIG); }
        parts.push(value);
      }
    } catch (e) {
      if (e instanceof UserError || !parts.length || !/junk/i.test(String(e && e.message))) throw e;
    }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const utf8 = (b) => new TextDecoder('utf-8').decode(b);
  const parseXml = (text) => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) fail('문서 안의 XML을 읽지 못했어요. 파일이 손상됐을 수 있어요.');
    return doc;
  };
  const kids = (el, name) => Array.from(el.children).filter((c) => c.localName === name);
  const desc = (el, name) => Array.from(el.getElementsByTagNameNS('*', name));
  const cell = (s) => s.trim().replace(/\|/g, '\\|').replace(/\s*\n\s*/g, '<br>') || ' ';

  function mdTable(rows) {
    rows = rows.filter((r) => r.length);
    if (!rows.length) return '';
    const n = Math.max(...rows.map((r) => r.length));
    const line = (r) => '| ' + Array.from({ length: n }, (_, i) => cell(r[i] || '')).join(' | ') + ' |';
    return [line(rows[0]), '|' + ' --- |'.repeat(n), ...rows.slice(1).map(line)].join('\n');
  }
  const joinBlocks = (blocks) => blocks.map((b) => b.replace(/\s+$/, '')).filter((b) => b.trim()).join('\n\n');

  // ---------- ZIP (중앙 디렉터리 기준) ----------
  async function readZip(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) fail('압축 구조를 찾지 못했어요. 파일이 손상됐거나 다른 형식일 수 있어요.');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    if (p === 0xffffffff) fail('너무 큰 압축 파일(zip64)은 아직 지원하지 않아요.');
    const entries = new Map();
    const budget = { left: MAX_OUT };
    for (let k = 0; k < count; k++) {
      if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) fail('압축 목록이 손상됐어요.');
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = utf8(buf.subarray(p + 46, p + 46 + nlen));
      entries.set(name, { flags, method, csize, usize, local });
      p += 46 + nlen + xlen + clen;
    }
    async function bytes(name) {
      const e = entries.get(name);
      if (!e) return null;
      if (e.flags & 1) fail('암호가 걸린 문서예요. 암호를 풀고 저장한 뒤 올려 주세요.');
      if (e.usize > budget.left) fail(TOO_BIG); // 적힌 크기로 먼저 거르고, 거짓 크기는 inflateRaw가 막는다
      if (dv.getUint32(e.local, true) !== 0x04034b50) fail('압축 항목이 손상됐어요.');
      const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
      const data = buf.subarray(start, start + e.csize);
      if (e.method === 0) return data;
      if (e.method === 8) return inflateRaw(data, budget);
      fail('지원하지 않는 압축 방식이에요.');
    }
    return {
      names: () => Array.from(entries.keys()),
      has: (n) => entries.has(n),
      text: async (n) => { const b = await bytes(n); return b && utf8(b); },
      xml: async (n) => { const b = await bytes(n); return b && parseXml(utf8(b)); },
    };
  }
  const byNum = (a, b) => (+a.match(/(\d+)\.xml$/)[1]) - (+b.match(/(\d+)\.xml$/)[1]);

  // OOXML(docx/pptx) 글자 모으기: run이 쪼개져도 구분자 없이 이어 붙인다
  function ooText(node) {
    let s = '';
    for (const c of node.children) {
      const n = c.localName;
      if (n === 't') s += c.textContent;
      else if (n === 'tab') s += '\t';
      else if (n === 'br' || n === 'cr') s += '\n';
      else if (['pPr', 'rPr', 'endParaRPr', 'Fallback', 'delText', 'instrText'].includes(n)) continue;
      else s += ooText(c);
    }
    return s;
  }

  // ---------- DOCX ----------
  async function docx(zip, warnings) {
    const doc = await zip.xml('word/document.xml');
    if (!doc) fail('Word 문서 본문(word/document.xml)이 없어요.');
    const styleName = {};
    const styles = await zip.xml('word/styles.xml');
    if (styles) for (const s of desc(styles, 'style')) {
      const nm = kids(s, 'name')[0];
      if (nm) styleName[s.getAttribute('w:styleId')] = (nm.getAttribute('w:val') || '').toLowerCase();
    }
    const para = (p) => {
      const text = ooText(p).trim();
      if (!text) return '';
      const pPr = kids(p, 'pPr')[0];
      const sid = pPr && kids(pPr, 'pStyle')[0] ? kids(pPr, 'pStyle')[0].getAttribute('w:val') : '';
      const name = styleName[sid] || (sid || '').toLowerCase();
      const h = name.match(/^heading ?(\d)$/);
      if (name === 'title') return '# ' + text;
      if (h) return '#'.repeat(Math.min(6, +h[1] + 1)) + ' ' + text;
      if (pPr && kids(pPr, 'numPr').length) return '- ' + text;
      return text;
    };
    const cellText = (tc) => blocks(tc).join('\n');
    const table = (tbl) => mdTable(kids(tbl, 'tr').map((tr) => kids(tr, 'tc').map(cellText)));
    function blocks(container) {
      const out = [];
      for (const c of container.children) {
        if (c.localName === 'p') out.push(para(c));
        else if (c.localName === 'tbl') out.push(table(c));
        else if (c.localName === 'sdt') for (const sc of kids(c, 'sdtContent')) out.push(...blocks(sc));
      }
      return out.filter(Boolean);
    }
    const body = desc(doc, 'body')[0];
    if (zip.names().some((n) => n.startsWith('word/media/'))) warnings.push('문서 안의 그림은 옮기지 않았어요.');
    return joinBlocks(blocks(body));
  }

  // ---------- PPTX ----------
  async function pptx(zip, warnings) {
    let order = [];
    const pres = await zip.xml('ppt/presentation.xml');
    const rels = await zip.xml('ppt/_rels/presentation.xml.rels');
    if (pres && rels) {
      const target = {};
      for (const r of desc(rels, 'Relationship')) target[r.getAttribute('Id')] = r.getAttribute('Target');
      order = desc(pres, 'sldId').map((s) => target[s.getAttribute('r:id')])
        .filter(Boolean).map((t) => 'ppt/' + t.replace(/^\/?(ppt\/)?/, ''));
    }
    if (!order.length || !order.every((n) => zip.has(n))) {
      order = zip.names().filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(byNum);
    }
    const out = [];
    for (let i = 0; i < order.length; i++) {
      const doc = await zip.xml(order[i]);
      let title = '';
      const body = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (c.localName === 'sp') {
            const ph = desc(c, 'ph')[0];
            const paras = desc(c, 'p').map((p) => ooText(p).trim()).filter(Boolean);
            if (!paras.length) continue;
            if (!title && ph && /title/i.test(ph.getAttribute('type') || '')) title = paras.join(' ');
            else body.push(paras.map((t) => '- ' + t).join('\n'));
          } else if (c.localName === 'grpSp') walk(c);
          else if (c.localName === 'graphicFrame') {
            for (const tbl of desc(c, 'tbl')) {
              body.push(mdTable(kids(tbl, 'tr').map((tr) => kids(tr, 'tc')
                .map((tc) => desc(tc, 'p').map((p) => ooText(p).trim()).filter(Boolean).join('\n')))));
            }
          }
        }
      };
      const tree = desc(doc, 'spTree')[0];
      if (tree) walk(tree);
      out.push('## ' + (title || '슬라이드 ' + (i + 1)), ...body);
    }
    if (zip.names().some((n) => n.startsWith('ppt/media/'))) warnings.push('슬라이드 안의 그림·차트는 옮기지 않았어요.');
    warnings.push('발표자 노트는 옮기지 않았어요.');
    return { md: joinBlocks(out), hasText: out.some((b) => !/^## 슬라이드 \d+$/.test(b)) };
  }

  // ---------- HWPX ----------
  async function hwpx(zip, warnings) {
    const manifest = await zip.text('META-INF/manifest.xml');
    if (manifest && /encryption-data/i.test(manifest)) fail('암호가 걸린 한글 문서예요. 암호를 풀고 저장한 뒤 올려 주세요.');
    const sections = zip.names().filter((n) => /^Contents\/section\d+\.xml$/.test(n)).sort(byNum);
    if (!sections.length) fail('한글 문서 본문(Contents/section*.xml)이 없어요.');
    const tText = (t) => {
      let s = '';
      for (const n of t.childNodes) {
        if (n.nodeType === 3) s += n.nodeValue;
        else if (n.localName === 'tab') s += '\t';
        else if (n.localName === 'lineBreak') s += '\n';
        else if (n.localName === 'nbSpace' || n.localName === 'fwSpace') s += ' ';
      }
      return s;
    };
    const table = (tbl) => mdTable(kids(tbl, 'tr').map((tr) => kids(tr, 'tc')
      .map((tc) => kids(tc, 'subList').flatMap(paras).join('\n'))));
    // 문단 하나 → 블록들(문단 글자 + 그 안의 표·글상자)
    function paras(container) {
      const out = [];
      for (const p of kids(container, 'p')) {
        let text = '';
        const extra = [];
        for (const run of kids(p, 'run')) {
          for (const c of run.children) {
            const n = c.localName;
            if (n === 't') text += tText(c);
            else if (n === 'tbl') extra.push(table(c));
            else if (n === 'ctrl') { // 머리말·꼬리말은 빼고 각주·미주만
              for (const note of [...kids(c, 'footNote'), ...kids(c, 'endNote')]) for (const sl of kids(note, 'subList')) extra.push(...paras(sl));
            } else for (const sl of desc(c, 'subList')) extra.push(...paras(sl)); // 글상자 등
          }
        }
        out.push(text.trim(), ...extra);
      }
      return out.filter(Boolean);
    }
    const out = [];
    for (const s of sections) out.push(...paras((await zip.xml(s)).documentElement));
    if (zip.names().some((n) => n.startsWith('BinData/'))) warnings.push('문서 안의 그림은 옮기지 않았어요.');
    return joinBlocks(out);
  }

  // ---------- HWP 5 (CFB) ----------
  function readCfb(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if (buf.length < 512 || sig.some((b, i) => buf[i] !== b)) fail('한글(.hwp) 파일 구조가 아니에요. 파일이 손상됐을 수 있어요.');
    const ss = 1 << dv.getUint16(0x1e, true), mss = 1 << dv.getUint16(0x20, true);
    const END = 0xfffffffe, FREE = 0xffffffff;
    const sector = (id) => {
      const off = (id + 1) * ss;
      if (off + ss > buf.length) fail('한글 파일이 잘렸거나 손상됐어요.');
      return buf.subarray(off, off + ss);
    };
    const maxSectors = Math.floor(buf.length / ss); // 어떤 체인도 파일에 든 섹터 수보다 길 수 없다
    const BROKEN = '한글 파일의 섹터 연결이 손상됐어요.';
    const u32 = (arr, i) => (arr[i] | (arr[i + 1] << 8) | (arr[i + 2] << 16) | (arr[i + 3] << 24)) >>> 0;
    // FAT 섹터 목록: 헤더의 DIFAT 109칸 + DIFAT 체인
    const fatSectors = new Set();
    const addFat = (v) => { if (v < END) { fatSectors.add(v); if (fatSectors.size > maxSectors) fail(BROKEN); } };
    for (let i = 0; i < 109; i++) addFat(dv.getUint32(0x4c + i * 4, true));
    for (let d = dv.getUint32(0x44, true), seenDifat = new Set(); d < END;) {
      if (seenDifat.has(d) || seenDifat.size >= maxSectors) fail(BROKEN); // DIFAT 순환
      seenDifat.add(d);
      const s = sector(d);
      for (let i = 0; i < ss / 4 - 1; i++) addFat(u32(s, i * 4));
      d = u32(s, ss - 4);
    }
    const fat = [];
    for (const f of fatSectors) { const s = sector(f); for (let i = 0; i < ss; i += 4) fat.push(u32(s, i) >>> 0); }
    const chain = (start, table) => {
      const ids = [], seen = new Set();
      for (let id = start; id !== END && id !== FREE; id = table[id]) {
        if (id >= table.length || seen.has(id) || ids.length >= maxSectors) fail(BROKEN); // 순환·범위 밖
        seen.add(id);
        ids.push(id);
      }
      return ids;
    };
    const readBig = (start) => {
      const ids = chain(start, fat), out = new Uint8Array(ids.length * ss);
      ids.forEach((id, k) => out.set(sector(id), k * ss));
      return out;
    };
    const dir = readBig(dv.getUint32(0x30, true));
    const ents = [];
    for (let o = 0; o + 128 <= dir.length; o += 128) {
      const e = new DataView(dir.buffer, dir.byteOffset + o, 128);
      const nlen = e.getUint16(0x40, true);
      ents.push({
        name: String.fromCharCode(...new Uint16Array(dir.slice(o, o + Math.max(0, nlen - 2)).buffer)),
        type: e.getUint8(0x42), left: e.getUint32(0x44, true), right: e.getUint32(0x48, true),
        child: e.getUint32(0x4c, true), start: e.getUint32(0x74, true), size: e.getUint32(0x78, true),
      });
    }
    const root = ents[0];
    if (!root || root.type !== 5) fail('한글 파일의 목록이 손상됐어요.');
    const miniStream = readBig(root.start);
    const miniFat = [];
    const mf = dv.getUint32(0x3c, true);
    if (mf < END) { const b = readBig(mf); for (let i = 0; i < b.length; i += 4) miniFat.push(u32(b, i) >>> 0); }
    const cutoff = dv.getUint32(0x38, true);
    const paths = new Map(), seen = new Set();
    // 디렉터리 트리를 반복문으로 돈다(재귀 깊이·순환 방지). 순서는 상관없다: 본문 섹션은 이름으로 정렬한다
    for (const stack = [[root.child, '']]; stack.length;) {
      const [id, prefix] = stack.pop();
      if (id === FREE || id >= ents.length || seen.has(id)) continue;
      seen.add(id);
      const e = ents[id];
      paths.set(prefix + e.name, e);
      stack.push([e.left, prefix], [e.right, prefix]);
      if (e.type === 1) stack.push([e.child, prefix + e.name + '/']);
    }
    return {
      names: () => Array.from(paths.keys()),
      read(path) {
        const e = paths.get(path);
        if (!e || e.type !== 2) return null;
        if (e.size < cutoff) {
          const ids = chain(e.start, miniFat), out = new Uint8Array(ids.length * mss);
          ids.forEach((id, k) => out.set(miniStream.subarray(id * mss, id * mss + mss), k * mss));
          return out.subarray(0, e.size);
        }
        return readBig(e.start).subarray(0, e.size);
      },
    };
  }

  // 제어문자 폭: pyhwp hwp5/binmodel/controlchar.py 및 한컴 HWP 5.0 공개 스펙 기준.
  // CHAR(1 wchar)=0,10,13,24~31 / INLINE·EXTENDED(8 wchar)=1~9,11,12,14~23
  const ONE_WCHAR = new Set([0, 10, 13, 24, 25, 26, 27, 28, 29, 30, 31]);
  function paraText(data) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let s = '';
    for (let i = 0; i + 1 < data.length;) {
      const c = dv.getUint16(i, true);
      if (c >= 32) { s += String.fromCharCode(c); i += 2; continue; }
      if (ONE_WCHAR.has(c)) {
        if (c === 10) s += '\n';
        else if (c === 24) s += '-';
        else if (c === 30 || c === 31) s += ' ';
        i += 2;
      } else {
        if (c === 9) s += '\t';
        i += 16;
      }
    }
    return s;
  }

  const TAG = { PARA_HEADER: 66, PARA_TEXT: 67, CTRL_HEADER: 71 };
  function records(data) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const out = [];
    for (let p = 0; p + 4 <= data.length;) {
      const h = dv.getUint32(p, true);
      let size = h >>> 20;
      p += 4;
      if (size === 0xfff) { if (p + 4 > data.length) break; size = dv.getUint32(p, true); p += 4; }
      if (p + size > data.length) break;
      out.push({ tag: h & 0x3ff, level: (h >>> 10) & 0x3ff, data: data.subarray(p, p + size), kids: [] });
      p += size;
    }
    return out;
  }
  // 레벨로 트리를 만든 뒤 문단을 순서대로 펼친다(표 셀·글상자·각주 문단도 그 자리에서)
  function hwpParagraphs(recs) {
    const top = [], stack = [];
    for (const r of recs) {
      while (stack.length && stack[stack.length - 1].level >= r.level) stack.pop();
      (stack.length ? stack[stack.length - 1].kids : top).push(r);
      stack.push(r);
    }
    const ctrlId = (r) => r.data.length >= 4 ? String.fromCharCode(r.data[3], r.data[2], r.data[1], r.data[0]) : '';
    const out = [];
    const emit = (nodes) => {
      for (const n of nodes) {
        if (n.tag === TAG.PARA_HEADER) {
          const t = n.kids.find((k) => k.tag === TAG.PARA_TEXT);
          if (t) out.push(paraText(t.data).trim());
          for (const k of n.kids) if (k.tag === TAG.CTRL_HEADER && !['head', 'foot'].includes(ctrlId(k))) emit(k.kids);
        } else emit(n.kids);
      }
    };
    emit(top);
    return out.filter(Boolean);
  }

  async function hwp(buf, warnings) {
    const cfb = readCfb(buf);
    const header = cfb.read('FileHeader');
    if (!header || header.length < 40 || !utf8(header.subarray(0, 17)).startsWith('HWP Document File')) {
      fail('한글 문서 머리 정보가 없어요. 한글 3.0 이하 문서이거나 손상된 파일일 수 있어요. ' + RESAVE);
    }
    const hd = new DataView(header.buffer, header.byteOffset, header.byteLength);
    if (hd.getUint32(32, true) >>> 24 !== 5) fail('한글 5.0 형식이 아니에요. ' + RESAVE);
    const props = hd.getUint32(36, true);
    if (props & 2) fail('암호가 걸린 한글 문서예요. 암호를 풀고 저장한 뒤 올려 주세요.');
    if (props & 4) fail('배포용 한글 문서는 내용을 꺼낼 수 없어요. 원본 문서를 ' + RESAVE.replace('다시 ', ''));
    const sections = cfb.names().filter((n) => /^BodyText\/Section\d+$/.test(n))
      .sort((a, b) => +a.match(/\d+$/)[0] - +b.match(/\d+$/)[0]);
    if (!sections.length) fail('한글 문서 본문(BodyText)이 없어요.');
    const out = [], budget = { left: MAX_OUT };
    for (const s of sections) {
      let data = cfb.read(s);
      if (props & 1) {
        try { data = await inflateRaw(data, budget); } catch (e) {
          if (e instanceof UserError) throw e;
          fail('한글 문서 본문 압축을 풀지 못했어요. 파일이 손상됐을 수 있어요.');
        }
      }
      out.push(...hwpParagraphs(records(data)));
    }
    warnings.push('한글(.hwp) 표는 칸 구분 없이 줄글로 옮겨져요. 표가 중요하면 hwpx로 저장해 올려 주세요.');
    if (cfb.names().some((n) => n.startsWith('BinData/'))) warnings.push('문서 안의 그림은 옮기지 않았어요.');
    return joinBlocks(out);
  }

  // ---------- PDF ----------
  let pdfjsPromise = null;
  function loadPdfjs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import(PDFJS + 'pdf.min.mjs').then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
        return lib;
      }).catch((e) => { pdfjsPromise = null; throw e; });
    }
    return pdfjsPromise;
  }
  // 한글로 끝나고 한글로 이어지는 줄 사이에 띄어쓰기가 있었는지 짐작한다. 낱말 가운데서 끊긴 줄은 붙이고, 조사·어미로 끝난 줄은 띄운다
  const TAIL = /^(다|요|음|함|까|는|은|을|를|가|에|의|로|고|며|면|서|지|여|된|될|에서|에게|으로|부터|까지|와|과|도|만|였다|했다|한다|된다|이다)(?=[\s.,?!)]|$)/;
  const joint = (a, b) => (!TAIL.test(b) && /[고서지는은을를에의로과와도면며게이가]$/.test(a) ? ' ' : '');
  // PDF에는 문단 정보가 없어 화면 줄마다 끊긴다. 다음 줄 첫 낱말이 들어갈 자리가 없던 줄과 큰 글자 제목 줄은 다음 줄과 잇는다
  // 목록 기호에서 '다.'는 뺀다: 문장 끝 '있 / 다.'로 끊긴 줄이 훨씬 많다
  function pdfLines(items) {
    const L = [];
    let cur = null;
    for (const it of items) {
      if (!('str' in it)) continue;
      if (!cur) cur = { t: '', h: 0, r: 0 };
      const str = it.str.replace(/[\u0000-\u001f\u007f]/g, ' '); // 크롬에서 저장한 PDF는 글꼴에 따라 띄어쓰기가 제어 문자(U+0001)로 나와 제목에 네모로 보였다
      cur.t += str;
      if (str.trim()) { cur.h = Math.max(cur.h, it.height || 0); cur.r = Math.max(cur.r, it.transform[4] + (it.width || 0)); }
      if (it.hasEOL) { L.push(cur); cur = null; }
    }
    if (cur) L.push(cur);
    const ls = L.filter((l) => l.t.trim());
    if (!ls.length) return '';
    const right = Math.max(...ls.map((l) => l.r)), hs = ls.flatMap((l) => Array(Math.min(l.t.trim().length, 200)).fill(l.h)).sort((a, b) => a - b), body = hs[hs.length >> 1];
    let out = '';
    ls.forEach((l, i) => {
      const n = ls[i + 1], t = l.t.trim();
      out += t;
      if (!n) return;
      const same = Math.abs(l.h - n.h) < 0.6, full = l.r + (n.t.trim().split(/\s/)[0].length + 0.5) * l.h > right && t.length > 15 && !/[다요음함][.!?]$/.test(t), big = l.h > body * 1.15 && t.length < 60;
      out += same && (full || big) && !/^([-•·○●■◦*]|\d+[.)]|[가나라마바사아자차카타파하][.)]|[ⅠⅡⅢⅣⅤ])/.test(n.t.trim()) ? (/\s$/.test(l.t) || /^\s/.test(n.t) || big || !/[가-힣]$/.test(t) || !/^[가-힣]/.test(n.t) ? ' ' : joint(t, n.t)) : '\n';
    });
    return out;
  }
  async function pdf(buf, warnings) {
    let lib;
    try { lib = await loadPdfjs(); } catch (e) { fail('PDF 읽기 도구를 불러오지 못했어요. 페이지를 새로 고친 뒤 다시 시도해 주세요.'); }
    const task = lib.getDocument({ data: buf, cMapUrl: PDFJS + 'cmaps/', cMapPacked: true, isEvalSupported: false });
    const SLOW = '시간이 너무 오래 걸리는 PDF예요. 원본 문서를 hwpx나 docx로 저장해 올려 주세요.';
    // 시간 제한: 넘으면 작업을 없애(워커 종료) 탭이 계속 붙잡히지 않게 한다
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => { task.destroy(); rej(new UserError(SLOW)); }, PDF_TIMEOUT_MS); });
    try {
      let doc;
      try {
        doc = await Promise.race([task.promise, timeout]);
      } catch (e) {
        if (e instanceof UserError) throw e;
        if (e && e.name === 'PasswordException') fail('암호가 걸린 PDF예요. 암호를 풀고 저장한 뒤 올려 주세요.');
        fail('PDF를 열지 못했어요. 파일이 손상됐을 수 있어요.');
      }
      if (doc.numPages > MAX_PDF_PAGES) fail('PDF가 너무 길어요(' + MAX_PDF_PAGES + '쪽 초과). 보고서 부분만 나눠 저장해 올려 주세요.');
      var pages = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const tc = await Promise.race([doc.getPage(i).then((p) => p.getTextContent()), timeout]);
        pages.push(pdfLines(tc.items));
      }
    } finally {
      clearTimeout(timer);
      task.destroy();
    }
    const md = joinBlocks(pages);
    // 그림으로만 된 PDF는 쪽 번호·머리글 몇 글자만 나온다(실제 12쪽 보고서에서 51자). 여러 쪽인데 쪽당 30자 미만이면 스캔본으로 본다. OCR은 하지 않는다.
    const chars = md.replace(/\s/g, '').length;
    if (chars < 10 || (pages.length >= 2 && chars / pages.length < 30)) fail('글자를 읽을 수 없는 PDF(스캔본이나 그림으로 된 PDF)예요. 원본 문서를 hwpx나 docx로 저장해 올려 주세요.');
    warnings.push('PDF는 줄 단위로만 옮겨져요. 제목·표 모양은 사라질 수 있어요.');
    return md;
  }

  // ---------- TXT ----------
  function txt(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
    catch (e) { return new TextDecoder('euc-kr').decode(buf); } // 옛 메모장 저장(ANSI)
  }

  // ---------- 진입점 ----------
  const OLD = { doc: 'Word 97-2003(.doc)', ppt: 'PowerPoint 97-2003(.ppt)', xls: 'Excel', xlsx: 'Excel', hwt: '한글 서식', rtf: 'RTF', odt: 'ODT' };
  async function toMarkdown(file) {
    const ext = ((file && file.name) || '').toLowerCase().split('.').pop();
    const format = ext;
    const warnings = [];
    try {
      if (!file || typeof file.arrayBuffer !== 'function') fail('파일을 받지 못했어요.');
      if (!['hwp', 'hwpx', 'docx', 'pptx', 'pdf', 'txt'].includes(ext)) {
        fail((OLD[ext] ? OLD[ext] + ' 형식은' : '이 형식은') + ' 지원하지 않아요. ' + RESAVE);
      }
      if (file.size > MAX_BYTES) fail('파일이 너무 커요(50MB 초과). 그림을 줄이거나 나눠서 올려 주세요.');
      const buf = new Uint8Array(await file.arrayBuffer());
      let md;
      if (ext === 'txt') md = txt(buf);
      else if (ext === 'pdf') md = await pdf(buf, warnings);
      else if (ext === 'hwp') md = await hwp(buf, warnings);
      else {
        if (buf[0] === 0xd0 && buf[1] === 0xcf) fail('암호가 걸렸거나 옛 형식으로 저장된 문서예요. 암호를 풀고 ' + RESAVE);
        const zip = await readZip(buf);
        if (ext === 'docx') md = await docx(zip, warnings);
        else if (ext === 'hwpx') md = await hwpx(zip, warnings);
        else {
          const r = await pptx(zip, warnings);
          if (!r.hasText) fail('슬라이드에서 글자를 찾지 못했어요. 그림으로만 된 슬라이드는 읽을 수 없어요.');
          md = r.md;
        }
      }
      md = (md || '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (!md) fail('문서에서 글자를 찾지 못했어요. 빈 문서이거나 그림으로만 된 문서일 수 있어요.');
      if (ext !== 'txt') warnings.push(LOSSY);
      return { ok: true, md, format, warnings };
    } catch (e) {
      const error = e instanceof UserError ? e.message : '파일을 읽는 중 문제가 생겼어요. 파일이 손상됐을 수 있어요. ' + RESAVE;
      if (!(e instanceof UserError)) console.warn('[TgConvert]', format, e && e.name); // 내용은 남기지 않음
      return { ok: false, md: '', format, warnings, error };
    }
  }

  // 학생부 검사 등 글자 비교용: NFC로 합치고 폭 0 문자를 지우고 공백을 하나로
  const normalizeText = (s) => String(s == null ? '' : s).normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();

  window.TgConvert = { toMarkdown, normalizeText };
})();
