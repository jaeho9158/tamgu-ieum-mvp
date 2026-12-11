// 논문용어사전 뷰어의 용어 색인·매칭 엔진을 탐구이음으로 가져오고, 용어마다 고교 과목 대분류를 미리 붙인다.
// 실행: node tools/build-field-index.mjs [용어사전 저장소 경로]   (기본 ~/용돈벌이)
// 용어사전 저장소의 커밋된 HEAD에서만 읽는다(작업 중인 변경은 섞지 않음).
// 과목 매핑은 이 파일에만 있다. 고친 뒤 다시 실행하면 field-index.json에 반영된다.
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SUBJECTS = ['물리학', '화학', '생명과학', '지구과학', '수학', '정보'];
const [PHY, CHE, BIO, EAR, MAT, INF] = SUBJECTS;

// 용어사전 분야 → 과목. 공학은 따로 두지 않고 바탕 학문으로 보낸다
// (화학공학 → 화학, 생명공학·의공학 → 생명과학, 기계·전기전자 → 물리학, 산업공학 → 수학, 로봇·정보보안 → 정보).
// 여기 없는 분야(인문·사회 등)는 과목에 넣지 않는다.
const DEFAULT = {
  phys: PHY, optics: PHY, nuclear: PHY, radio: PHY, mechanical: PHY, aviation: PHY, naval: PHY, arch: PHY, eng: PHY, electrical: PHY,
  chem: CHE, chemeng: CHE, cosmetic: CHE, materials: CHE, fire: CHE,
  bio: BIO, biotech: BIO, neuro: BIO, agri: BIO, livestock: BIO, forestry: BIO, food: BIO, medlab: BIO, biomed: BIO,
  med: BIO, nursing: BIO, pharm: BIO, dent: BIO, kmed: BIO, vet: BIO, ems: BIO, rehab: BIO, pubhealth: BIO, toxicol: BIO,
  earth: EAR, astro: EAR, meteor: EAR, ocean: EAR, env: EAR,
  math: MAT, stat: MAT, indeng: MAT,
  cs: INF, cyber: INF, robotics: INF,
};
// 하위분류(용어사전 SUB_CATEGORY_ORDER 이름)로 기본값을 덮는다. 위에서부터 처음 맞는 규칙.
const SUB_RULES = [
  ['eng', /화학/, CHE], ['eng', /산업/, MAT], ['eng', /소프트웨어/, INF],
  ['electrical', /통신|신호처리|컴퓨터구조|엣지컴퓨팅|하드웨어보안/, INF],
  ['aviation', /궤도|우주환경/, EAR],
  ['ocean', /생물|생태/, BIO],
  ['pharm', /의약품화학|제제/, CHE],
  ['food', /식품과학|식품가공|식품분석/, CHE],
  ['env', /환경공학|오염/, CHE],
];
// 연구방법·측정도구·윤리는 어느 탐구에나 나와서 과목 판단에서 빼고 다음 분야를 본다.
const IGNORE = new Set(['method', 'tool', 'ethics']);
// 사전에는 있지만 어느 분야 보고서에나 일상어로 나와 분야 판정을 흐리는 낱말(실제 학생 보고서 검증에서 찾음).
// 이 표제어는 분류 색인에서 뺀다. 예: 이미지 분류 보고서의 '정확도', 플랑크 상수 보고서의 '상수'가 생명과학으로 잡힘.
const GENERIC = new Set(['정확도', '상수', '흡수', '밀도', '단조', '재활용', '정규화', '최적화', '기체', '압력', '영향도', '함수', '정확성',
  '효율', '안정성', '신뢰도', '민감도', '오차', '비율', '변화량', '농도', '속도', '에너지', '구조', '시스템', '모델', '반응']);

// ---- 분류 전용 고교 기본 용어(탐구이음에서만 씀, 용어사전에는 넣지 않음) ----
// 용어사전은 논문 용어 위주라 '도함수'·'정적분' 같은 교과서 기본 용어가 빠져 있다.
// 사전에 같은 표제어(공백 무시)가 있으면 건너뛴다. 다른 과목 글에도 흔한 낱말
// (변수·함수·조합·번역·넓이·탐색·정렬 등)은 오탐이 나서 일부러 넣지 않았다.
const EXTRA = {
  [PHY]: ['phys', '등가속도 운동, 작용 반작용, 충격량, 일과 에너지 정리, 역학적 에너지, 열역학 제1법칙, 열역학 제2법칙, 열기관의 효율, ' +
    '특수 상대성 이론, 돌림힘, 포물선 운동, 등속 원운동, 구심력, 만유인력 법칙, 단진자, 운동량 보존 법칙, 전기장, 전기력선, 쿨롱 법칙, ' +
    '옴의 법칙, 축전기, 전기 용량, 로렌츠 힘, 패러데이 법칙, 렌츠 법칙, 상호유도, 자체유도, 다이오드, 트랜지스터, 물질파, 이중 슬릿 실험, ' +
    '불확정성 원리, 보어 원자 모형, 에너지 준위, 선 스펙트럼, 에너지 띠, 띠틈'],
  [CHE]: ['chem', '분자간 힘, 쌍극자 모멘트, 오비탈, 전자 배치, 원자가 전자, 이온화 에너지, 원자 반지름, 루이스 전자점식, 전자쌍 반발 이론, ' +
    '결합각, 몰 농도, 퍼센트 농도, 이상 기체 방정식, 증기 압력, 끓는점 오름, 어는점 내림, 삼투압, 반응 엔탈피, 헤스 법칙, 결합 에너지, ' +
    '상평형 그림, 중화 적정, 중화 반응, 산 염기 지시약, 수소 이온 농도, 이온화 상수, 완충 용액, 산화제, 환원제, 화학 전지, 전기 분해, ' +
    '반응 속도 식, 반응 차수, 평형 상수, 금속의 반응성, 계면활성제'],
  [BIO]: ['bio', '세포막, 능동 수송, 해당 과정, 시트르산 회로, 전자 전달계, 산화적 인산화, 캘빈 회로, 명반응, 탄소 고정, 항상성, 활동 전위, ' +
    '시냅스, 근수축, 항원 항체 반응, 효소 기질 복합체, 대립유전자, 우성, 열성, 유전자형, 표현형, 상동 염색체, 감수 분열, 반성 유전, ' +
    '복대립 유전, 다인자 유전, DNA 복제, 코돈, 오페론, 염색체 돌연변이, 유전자 재조합, 중합효소 연쇄 반응, 유전자 가위, 외래종, ' +
    '생태 피라미드, 개체군, 영양소, 탄수화물, 무기질, 비타민, 식중독, 혈압, 맥박, 체질량지수, 감염병, 예방 접종'],
  [EAR]: ['earth', '퇴적암, 화성암, 변성암, 절대 연령, 상대 연령, 지층 누중 법칙, 표준 화석, 시상 화석, 지질 시대, 판의 경계, 열점, 진원, 진앙, ' +
    '해수의 층상 구조, 용승, 표층 해류, 심층 순환, 지구 자기장, 고지자기, 케플러 법칙, 연주 시차, 분광형, H-R도, 별의 진화, 초신성, ' +
    '중성자별, 블랙홀, 허블 상수, 우주 배경 복사, 빅뱅 우주론, 암흑 물질, 암흑 에너지, 식현상, 적색 편이, 지구 온난화, 탄소 중립, ' +
    '탄소 발자국, 녹조, 적조, 탄소 순환, 질소 순환, 미세먼지, 산성비'],
  [MAT]: ['math', '지수함수, 로그함수, 상용로그, 삼각함수, 사인법칙, 코사인법칙, 등차수열, 등비수열, 수열의 합, 수학적 귀납법, 도함수, 미분계수, ' +
    '평균변화율, 순간변화율, 극댓값, 극솟값, 정적분, 부정적분, 구분구적법, 미적분의 기본 정리, 치환적분, 부분적분, 수열의 극한, 함수의 극한, ' +
    '순열, 이항정리, 조건부 확률, 독립 사건, 확률변수, 기댓값, 표준정규분포, 모평균 추정, 신뢰구간, 표본평균, 이차곡선, 포물선, 타원, ' +
    '쌍곡선, 평면벡터, 공간벡터, 벡터의 내적, 정사영, 공간좌표, 구의 방정식'],
  [INF]: ['cs', '알고리즘, 자료구조, 순서도, 의사코드, 조건문, 반복문, 이진 탐색, 선형 탐색, 프로토콜, 암호화, 피지컬 컴퓨팅, 기계학습, 지도 학습, ' +
    '비지도 학습, 강화 학습, 인공 신경망, 퍼셉트론, 분류 모델, 학습 데이터, 데이터 시각화, 데이터 전처리, 결측치, 이상치, 공공 데이터, ' +
    '빅데이터, 산점도, 히스토그램, 아두이노, 라즈베리파이, 마이크로컨트롤러, ' +
    // 설명 가능한 AI·언어 모델 쪽(실제 보고서에서 정보가 수학에 밀린 원인)
    'XAI, SHAP, 설명 가능한 인공지능, 설명 가능한 AI, 특성 기여도, 특성 중요도, 섀플리 값, 샤플리 값, 대리 모델, 블랙박스 모델, ' +
    '자연어 처리, 언어 모델, 대규모 언어 모델, 생성형 인공지능, 토큰화, 임베딩, 이미지 분류, 객체 탐지, 컴퓨터 비전'],
};

function subjectOf(cats, sub) {
  for (let i = 0; i < cats.length; i++) {
    const c = cats[i];
    if (IGNORE.has(c)) continue;
    if (!DEFAULT[c]) return null; // 대표 분야가 인문·사회 쪽이면 과목에 넣지 않는다
    // 하위분류는 대표 분야(첫 분야) 것이라 첫 분야일 때만 쓴다
    const rule = i === 0 && sub && SUB_RULES.find(([rc, re]) => rc === c && re.test(sub));
    return rule ? rule[2] : DEFAULT[c];
  }
  return null;
}

const repo = process.argv[2] || join(homedir(), '용돈벌이');
const out = join(dirname(fileURLToPath(import.meta.url)), '..');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 256 << 20 });
const head = git('rev-parse', '--short', 'HEAD').trim();

const src = JSON.parse(git('show', 'HEAD:viewer-index.json'));
const subOf = new Map(JSON.parse(git('show', 'HEAD:terms.json')).map((t) => [t.slug, t.subcategory || '']));
const compact = (t) => (t || '').replace(/\s+/g, '');
const used = new Map(); // 원래 분야 번호 → 새 번호
const catNo = (i) => { if (!used.has(i)) used.set(i, used.size); return used.get(i); };
const terms = [], subject = [];
const tally = {};
for (const row of src.terms) {
  const s = subjectOf(row[3].map((i) => src.categories[i]), subOf.get(row[0]));
  if (!s || GENERIC.has(compact(row[1]))) continue; // 과목이 안 붙는 용어·일반 낱말은 색인에서 뺀다
  const r = row.slice();
  r[3] = row[3].map(catNo);
  if (r.length > 6) r[6] = 0; // 7번째(옛 문맥 키워드)만 비운다. 8번째(병합된 제목)는 매칭에 쓰이므로 둔다
  while (r.length > 4 && !r[r.length - 1]) r.pop();
  terms.push(r);
  subject.push(SUBJECTS.indexOf(s));
  tally[s] = (tally[s] || 0) + 1;
}

const known = new Set(src.terms.flatMap((r) => [compact(r[1]), ...(Array.isArray(r[7]) ? r[7].map(compact) : [])]));
let added = 0;
for (const [s, [cat, list]] of Object.entries(EXTRA)) {
  for (const title of list.split(/,\s*/)) {
    if (known.has(compact(title))) continue;
    known.add(compact(title));
    terms.push([`tg-${added}`, title, /^[A-Za-z]/.test(title) ? title : '', [catNo(src.categories.indexOf(cat))]]);
    subject.push(SUBJECTS.indexOf(s));
    tally[s] = (tally[s] || 0) + 1;
    added++;
  }
}

const categories = [...used.keys()].map((i) => src.categories[i]);
mkdirSync(join(out, 'vendor'), { recursive: true });
writeFileSync(join(out, 'field-index.json'), JSON.stringify({
  v: src.v, source: '논문용어사전 ' + head + ' + 탐구이음 기본 용어 ' + added + '개', categories, terms,
  subjects: SUBJECTS, subject, // subject: terms와 같은 순서, subjects 번호
}));
writeFileSync(join(out, 'vendor', 'term-match.js'),
  // 일반 <script>로 불러오도록 함수로 감싼다(eval·new Function 없이 CSP에서 'unsafe-eval'을 뺄 수 있게, 최상위 이름 180개는 함수 안에 가둔다)
  `/* 논문용어사전 assets/term-match.js (커밋 ${head}) 원본을 함수로 감싼 것. 고치지 말고 tools/build-field-index.mjs로 다시 가져올 것 */\n` +
  'window.__TgTermMatch = (function () {\n' + git('show', 'HEAD:assets/term-match.js') +
  '\nreturn { decodeViewerIndex, buildExactIndex, matchTermsWithIndex, applySenseToMatches };\n})();\n');
console.log(`HEAD ${head}: 용어 ${terms.length}개 (사전 ${terms.length - added} + 기본 용어 ${added})`);
console.log(SUBJECTS.map((s) => `${s} ${tally[s] || 0}`).join(' · '));
