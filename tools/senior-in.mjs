// '내 별자리 건네기' 파일을 검사해 index.html의 LIB와 SENIOR에 넣을 줄로 바꿈.
// 쓰는 법: node tools/senior-in.mjs 받은파일.json   (파일 없이 돌리면 자체 점검)
// 사람이 꼭 할 일: 제목과 이유를 읽고 이름·학교·학생부 문장이 없는지 확인. 화면의 '견본' 표시는 id로 갈림: 여기서 나온 r_ 는 견본 표시가 붙지 않음.
import fs from 'fs';
import assert from 'assert';
const str = (x, n) => typeof x === 'string' && x.length <= n;
const safe = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' '); // 남이 쓴 글이라 </script> 등을 막음
const SUBJ = ['생명과학', '화학', '수학', '물리학', '지구과학', '정보'];
export function convert(d, key) {
  const no = (m) => { throw new Error(m); };
  if (d?.app !== 'ENGRAM-senior' || d.v !== 1) no('건네기 파일이 아님');
  if (!d.consent?.own || !d.consent.show || !d.consent.guardian) no('동의 세 가지가 모두 있지 않음');
  if (!/^\d{4}-\d\d-\d\d$/.test(d.at) || !str(d.dept, 20) || !d.dept.trim() || !['고1', '고2', '고3', '대학생'].includes(d.grade) || !str(d.note, 200)) no('기본 정보가 틀림');
  if (!Array.isArray(d.n) || d.n.length < 2 || d.n.length > 60) no('탐구 수가 틀림');
  d.n.forEach((x, i) => {
    if (!str(x.title, 140) || !x.title.trim() || !str(x.subject, 40) || ![1, 2, 3].includes(x.g) || !str(x.left, 60)) no(`${i + 1}번째 탐구가 틀림`);
    if (!Array.isArray(x.tags) || x.tags.length > 6 || !x.tags.every((t) => str(t, 30))) no(`${i + 1}번째 개념이 틀림`);
    if (!Array.isArray(x.from) || !x.from.every((f) => Number.isInteger(f.i) && f.i >= 0 && f.i < i && str(f.why, 80))) no(`${i + 1}번째 이음이 틀림(앞 탐구만 가리켜야 함)`);
    if (x.mix !== undefined && (!Array.isArray(x.mix) || !x.mix.every((m) => SUBJ.includes(m)))) no(`${i + 1}번째 함께 쓴 과목이 틀림`);
  });
  const id = (i) => `v${key}_${i}`, why = (x) => x.from.map((f) => f.why).filter(Boolean).join(' / ');
  const cnt = {}; d.n.forEach((x) => x.tags.forEach((t) => (cnt[t] = (cnt[t] || 0) + 1)));
  return {
    lib: d.n.map((x, i) => safe({ id: id(i), title: x.title, subj: x.subject, tags: x.tags, why: why(x) }) + ','),
    senior: safe({ id: 'r_' + key, real: true, univ: '실제 선배', dept: d.dept, grade: d.grade, consent: { ok: false, date: d.at }, kw: Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]).slice(0, 3), n: d.n.map((x, i) => [id(i), x.g, x.from.map((f) => f.i), why(x), [...new Set(x.mix || [])], x.left]), story: '', review: d.note }) + ',',
  };
}
if (process.argv[2]) {
  const r = convert(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), Date.now().toString(36));
  console.log('// LIB 끝에\n' + r.lib.join('\n') + '\n\n// SENIOR 끝에 (consent.ok는 원문 열람 동의라 false로 둠)\n' + r.senior);
} else {
  const ok = { app: 'ENGRAM-senior', v: 1, at: '2026-12-22', dept: '화학과', grade: '고3', note: '', consent: { own: true, show: true, guardian: true }, n: [{ title: '가</script>', subject: '화학', g: 1, tags: ['효소'], from: [], left: '' }, { title: '나', subject: '대수', g: 2, tags: ['효소'], from: [{ i: 0, why: '이유' }], left: '왜?', mix: ['생명과학'] }] };
  const r = convert(ok, 't');
  assert(!r.lib[0].includes('</script>') && JSON.parse(r.senior.slice(0, -1)).n[1][3] === '이유' && JSON.parse(r.senior.slice(0, -1)).n[1][4][0] === '생명과학' && JSON.parse(r.senior.slice(0, -1)).n[1][5] === '왜?');
  assert.throws(() => convert({ ...ok, n: [ok.n[0], { ...ok.n[1], mix: ['<b>'] }] }, 't'));
  assert.throws(() => convert({ ...ok, consent: { own: true } }, 't'));
  assert.throws(() => convert({ ...ok, n: [ok.n[1], ok.n[0]] }, 't'));
  console.log('자체 점검 통과');
}
