/* 탐구이음 보고서 과목 분류 (브라우저 안에서만, 보고서 내용은 기기 밖으로 보내지 않음)
   논문용어사전 뷰어의 용어 매칭 엔진(vendor/term-match.js)으로 보고서에 나온 학술 용어를 찾고,
   용어마다 미리 붙여 둔 과목(물리학·화학·생명과학·지구과학·수학·정보)으로 센다.
   사용: const r = await TgClassify.classify(md)
     → {ok, subjects, ranked, matched, confident, error?}
       ranked:   [{subject, count, terms[]}]  과목별 용어 수 순위(terms는 근거 용어, 최대 8개)
       subjects: ranked 중 뷰어의 문서 분야 추정 기준을 통과한 것(최대 3개). 잡힌 용어가 5개 미만이면 비어 있다.
       confident=false면 ranked는 '추정'으로만 보여 줄 것.
   과목 매핑·기본 용어·색인 갱신: tools/build-field-index.mjs를 고치고 node tools/build-field-index.mjs */
(function () {
  'use strict';

  const MAX_TERMS_SHOWN = 8;
  // 확신 기준(실제 학생 보고서 검증 후 강화): 잡힌 용어 6개 이상, 1위 3개 이상,
  // 1위가 2위의 1.5배 이상이면서 2개 이상 많아야 한다. 2:2 동점이 확신으로 나오던 문제를 막는다.
  const MIN_MATCHES = 6, MIN_TOP = 3, LEAD_RATIO = 1.5, LEAD_GAP = 2;
  const COMPACT_MIN = 4, COMPACT_MAX = 12;
  const base = new URL('.', document.currentScript ? document.currentScript.src : location.href);
  let enginePromise = null;

  // vendor/term-match.js는 빌드 때 함수로 감싸 둔 일반 스크립트라 <script>로 불러온다(eval 없음 → CSP에 'unsafe-eval' 불필요).
  // 최상위 이름 180개는 그 함수 안에 갇히고, 넘겨받는 window.__TgTermMatch 하나도 받자마자 지운다.
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.onload = () => { el.remove(); resolve(); };
      el.onerror = () => { el.remove(); reject(new Error('term-match load')); };
      document.head.appendChild(el);
    });
  }
  function loadEngine() {
    if (!enginePromise) {
      enginePromise = Promise.all([
        window.__TgTermMatch ? null : loadScript(new URL('vendor/term-match.js', base).href),
        fetch(new URL('field-index.json', base)).then((r) => { if (!r.ok) throw new Error('field-index ' + r.status); return r.json(); }),
      ]).then(([, index]) => {
        const TM = window.__TgTermMatch;
        delete window.__TgTermMatch;
        if (!TM) throw new Error('term-match missing');
        if (index.subjects.join() !== SUBJECT_LIST.join()) console.warn('[TgClassify] field-index.json 과목 목록이 classify.js와 다릅니다. 색인을 다시 만드십시오.');
        const subjectOf = new Map(index.terms.map((row, i) => [row[0], index.subjects[index.subject[i]]]));
        // 띄어쓰기 보조 단계용: 공백 뺀 한글 표제어(4글자 이상, 일반어 등급 2 미만) → {slug, 표제어}
        const compact = new Map();
        for (const row of index.terms) {
          const key = (row[1] || '').replace(/\s+/g, '');
          if (key.length >= COMPACT_MIN && /^[가-힣]+$/.test(key) && (row[4] || 0) < 2 && !compact.has(key)) compact.set(key, { slug: row[0], title_ko: row[1] });
        }
        return { TM, exact: TM.buildExactIndex(TM.decodeViewerIndex(index)), subjectOf, compact };
      }).catch((e) => { enginePromise = null; throw e; });
    }
    return enginePromise;
  }

  // 사전은 '판구조론'·'겉보기등급'처럼 붙여 쓴 표제어가 많은데 학생 글은 '판 구조론'처럼 띄어 쓴다.
  // 뷰어 엔진은 오탐을 막으려고 이걸 잡지 않으므로, 분류에서만 공백을 지운 글에서 4글자 이상 표제어를
  // 왼쪽부터 가장 긴 것으로 찾는다(짧은 낱말이 이웃과 우연히 붙는 오탐은 4글자 기준으로 막음).
  function spacedMatches(text, compact, seen) {
    const out = [];
    const s = text.replace(/\s+/g, '');
    for (let i = 0; i < s.length;) {
      let hit = 0;
      for (let n = Math.min(COMPACT_MAX, s.length - i); n >= COMPACT_MIN && !hit; n--) if (compact.has(s.substr(i, n))) hit = n;
      if (!hit) { i++; continue; }
      const t = compact.get(s.substr(i, hit));
      if (!seen.has(t.slug)) { seen.add(t.slug); out.push(t); }
      i += hit;
    }
    return out;
  }

  async function classify(md) {
    let engine;
    try { engine = await loadEngine(); } catch (e) {
      return { ok: false, subjects: [], ranked: [], matched: 0, confident: false, error: '과목 분류 자료를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주십시오.' };
    }
    const { TM, exact, subjectOf, compact } = engine;
    // 마크다운 기호(표 칸·제목·강조)는 낱말에 붙지 않게 공백으로
    const text = String(md || '').replace(/[|#>*`_]/g, ' ').replace(/^\s*-{3,}\s*$/gm, ' ');
    const matches = TM.applySenseToMatches(TM.matchTermsWithIndex(text, exact), text)
      .filter((m) => !m.distant && !m.nestedUnder); // 뷰어에서도 '다른 분야'·'기초 용어'로 접히는 것들
    matches.push(...spacedMatches(text, compact, new Set(matches.map((m) => m.slug))));

    const bySubject = new Map();
    let matched = 0;
    for (const m of matches) {
      const s = subjectOf.get(m.slug);
      if (!s) continue;
      matched++;
      if (!bySubject.has(s)) bySubject.set(s, []);
      bySubject.get(s).push(m.title_ko || m.title_en);
    }
    const ranked = [...bySubject.entries()]
      .map(([subject, terms]) => ({ subject, count: terms.length, terms: terms.slice(0, MAX_TERMS_SHOWN) }))
      .sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject));
    // 함께 보여 줄 과목은 뷰어 estimateDocumentFields 기준(1위 대비 15% 이상, 과목당 2개 이상, 고른 과목이 전체의 40% 이상)
    let subjects = [];
    const top1 = ranked[0] ? ranked[0].count : 0, top2 = ranked[1] ? ranked[1].count : 0;
    if (matched >= MIN_MATCHES && top1 >= MIN_TOP && top1 >= top2 * LEAD_RATIO && top1 - top2 >= LEAD_GAP) {
      const top = ranked[0].count;
      subjects = ranked.filter((r) => r.count >= 2 && r.count / top >= 0.15).slice(0, 3);
      if (subjects.reduce((n, r) => n + r.count, 0) / matched < 0.4) subjects = [];
    }
    return { ok: true, subjects, ranked, matched, confident: subjects.length > 0 };
  }

  // ---- 분야 선택 칸: 자동으로 고르고(여러 개 가능), 틀리면 사용자가 빼거나 더한다 ----
  // const p = TgClassify.picker(fieldsetEl, { name: 'field', onChange(values, source) {} });
  // await p.classify(md);  p.value → ['화학', '생명과학'] (없으면 [])   p.source → 'auto' | 'user' | ''
  // 사용자가 한 번 직접 고치면 다시 분류해도 덮어쓰지 않는다(추정만 알려 줌).
  const SUBJECT_LIST = ['물리학', '화학', '생명과학', '지구과학', '수학', '정보']; // build 스크립트 SUBJECTS와 같은 순서
  // 융합 분야로 함께 체크하려면 1위 용어 수의 이 비율 이상이어야 한다.
  // classify의 15% 기준 그대로면 화학공학 글의 생명과학 2개 같은 곁가지까지 체크된다.
  const FUSION_SHARE = 0.4;
  let pickerSeq = 0;
  // 따옴표 친 과목 이름들 + 마지막 이름 받침에 맞는 조사: q(['화학'], '입니다', '입니다') → '화학'이에요
  const q = (list, a, b) => {
    const w = list[list.length - 1];
    const c = w.charCodeAt(w.length - 1) - 0xac00;
    return list.map((x) => `'${x}'`).join('·') + (c >= 0 && c < 11172 && c % 28 ? a : b);
  };
  function picker(fieldset, opts) {
    const o = opts || {};
    const name = o.name || 'field';
    const id = 'tgp' + (++pickerSeq);
    fieldset.innerHTML = '<legend>분야 (여러 개 골라도 됩니다)</legend><div class="row" role="presentation"></div><p class="small mute" aria-live="polite"></p>';
    const row = fieldset.querySelector('div');
    const status = fieldset.querySelector('p');
    status.id = id + '-s';
    fieldset.setAttribute('aria-describedby', status.id);
    for (const s of SUBJECT_LIST) {
      const label = document.createElement('label');
      label.className = 'row';
      label.style.fontWeight = '400';
      const input = document.createElement('input');
      input.type = 'checkbox'; input.name = name; input.value = s;
      label.append(input, ' ' + s);
      row.append(label);
    }
    const boxes = () => [...row.querySelectorAll('input')];
    const state = { value: [], source: '' };
    const setValue = (list, source) => {
      state.value = SUBJECT_LIST.filter((s) => list.includes(s)); // 순서는 과목 목록 순
      state.source = state.value.length ? source : '';
      for (const b of boxes()) b.checked = state.value.includes(b.value);
      if (o.onChange) o.onChange(state.value.slice(), state.source);
    };
    row.addEventListener('change', () => {
      setValue(boxes().filter((b) => b.checked).map((b) => b.value), 'user');
      // 다 뺀 경우도 사용자의 결정이라 이후 자동 분류가 덮어쓰지 않게 둔다
      state.source = 'user';
      status.textContent = state.value.length ? `직접 고른 분야: ${state.value.join(', ')}` : '분야를 모두 뺐습니다. 하나 이상 골라 주십시오.';
    });
    status.textContent = '보고서를 넣으면 분야를 자동으로 골라 드립니다. 직접 골라도 됩니다.';
    return {
      get value() { return state.value.slice(); },
      get source() { return state.source; },
      set(list) { setValue((Array.isArray(list) ? list : [list]).filter((s) => SUBJECT_LIST.includes(s)), 'user'); },
      async classify(md) {
        status.textContent = '분야를 고르는 중이에요…';
        const r = await classify(md);
        const top = r.ranked[0];
        const auto = r.confident ? r.subjects.filter((x) => x.count / r.subjects[0].count >= FUSION_SHARE) : [];
        // 확신이 없을 때는 1위와 1개 차이 이내인 과목을 함께 후보로 보여 준다(근소한 1위 하나만 권하면 틀린 쪽으로 이끈다)
        const shown = auto.length ? auto : top ? r.ranked.filter((x) => x.count >= top.count - 1).slice(0, 3) : [];
        const why = shown.length ? ' (근거 용어: ' + shown.map((x) => x.terms.slice(0, shown.length > 1 ? 2 : 4).join(', ')).join(' / ') + ')' : '';
        if (!r.ok) status.textContent = r.error + ' 분야는 직접 골라 주십시오.';
        else if (state.source === 'user') {
          const names = auto.map((x) => x.subject);
          const same = names.length === state.value.length && names.every((n) => state.value.includes(n));
          status.textContent = '직접 고른 분야를 그대로 두겠습니다.' + (names.length && !same ? ` 자동 추정은 ${q(names, '입니다', '입니다')}.` : '');
        } else if (auto.length) {
          setValue(auto.map((x) => x.subject), 'auto');
          status.textContent = `자동으로 ${q(state.value, '을', '를')} 골랐습니다${why}. 틀리면 눌러서 빼거나 더해 주십시오.`;
        } else {
          setValue([], '');
          status.textContent = top
            ? `분야를 가를 만큼 학술 용어가 충분하지 않아 자동으로 고르지 못했습니다. ${shown.length > 1 ? '후보는 ' + q(shown.map((x) => x.subject), '입니다', '입니다') : '가장 가까워 보이는 건 ' + q([top.subject], '입니다', '입니다')}${why}. 직접 골라 주십시오.`
            : '분야를 알 만한 용어를 찾지 못했습니다. 직접 골라 주십시오.';
        }
        return r;
      },
    };
  }

  window.TgClassify = { classify, picker, SUBJECTS: SUBJECT_LIST };
})();
