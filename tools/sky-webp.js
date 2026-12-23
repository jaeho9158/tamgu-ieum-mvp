/* 별자리 삽화를 webp로 미리 구움. sky-art.js를 고치면 다시 돌릴 것: node tools/sky-webp.js <sharp 폴더>
   alphaQuality가 80보다 낮으면 후광에 동심원 띠가 생김.
   조각이 수백 개인 벡터를 지도에서 바로 쓰면 확대할 때마다 다시 그려 끊김 */
const fs = require('fs'), path = require('path'), sharp = require(process.argv[2] || 'sharp'), root = path.join(__dirname, '..');
const K = new Function(fs.readFileSync(path.join(root, 'sky-art.js'), 'utf8') + ';return SKYART')();
/* 단계 상징은 작은 그림만 씀 */
const jobs = [...K.list.flatMap(g => [[g.id, true, 560, ''], [g.id, false, 1100, '-big']]), ...K.stages.map(id => [id, true, 560, ''])];
Promise.all(jobs.map(async ([id, small, w, tail]) => {
  const svg = decodeURIComponent(K.img(id, small).split(',').slice(1).join(','));
  const r = await sharp(Buffer.from(svg), { density: 216 }).resize(w).webp({ quality: 55, alphaQuality: 80, effort: 6 }).toFile(path.join(root, 'icons/sky', id + tail + '.webp'));
  return r.size;
})).then(l => console.log(l.length + '개', Math.round(l.reduce((a, b) => a + b) / 1024) + 'KB'));
