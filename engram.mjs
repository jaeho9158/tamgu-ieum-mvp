// ENGRAM 공통 모듈: 임베딩(e5-small, 전이학습) + 작은 MLP. 서버(Node)와 브라우저(transformers.js) 모두에서 같은 코드로 동작
import { pipeline, env } from '@huggingface/transformers';
// Windows 경로 260자 제한: 작업 폴더가 길어 onnxruntime이 모델을 못 연다. 짧은 캐시 경로로
if (typeof window === 'undefined') env.cacheDir = process.env.ENGRAM_HF_CACHE || 'C:/Users/hssh9/.cache/engram-hf';
// 브라우저: 모델 파일은 Hugging Face에서 받고 Cache API에 둬서 재방문 때 다시 받지 않음. 학생 글은 어디로도 보내지 않음
else { env.allowRemoteModels = true; env.allowLocalModels = false; env.useBrowserCache = true; } // wasm은 기본값(jsdelivr onnxruntime-web, 번들과 같은 판)
// 모델이 몰래 바뀌지 않게 커밋 고정 (학습·평가에 쓴 것과 같은 판)
const REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
// 4.3.2는 토크나이저 확인 요청에 revision을 안 넘겨 main으로 나감 → 주소 틀 자체에 커밋을 박아 모든 파일을 같은 판으로
env.remotePathTemplate = `{model}/resolve/${REVISION}/`;

export const FIELDS = ['물리학', '화학', '생명과학', '지구과학', '수학', '정보'];
let extractor;
// e5는 입력 앞에 'query: '를 붙이고 mean pooling + 정규화를 써야 한다(모델 카드)
export async function embed(texts, batch = 64) {
  extractor ??= await pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8', revision: REVISION });
  const out = [];
  for (let i = 0; i < texts.length; i += batch) {
    const t = await extractor(texts.slice(i, i + batch).map((s) => 'query: ' + s), { pooling: 'mean', normalize: true });
    out.push(...t.tolist());
  }
  return out;
}
export const cos = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// ---- 은닉층 1개 MLP (ReLU, softmax). 가중치는 JSON 한 파일로 저장하고 forward는 몇 줄이라 어디서든 돈다
function rand(seed) { return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5); }
export function initMLP(nIn, nHid, nOut, seed = 7) {
  const r = rand(seed), s1 = Math.sqrt(2 / nIn), s2 = Math.sqrt(2 / nHid);
  return { W1: Array.from({ length: nHid }, () => Array.from({ length: nIn }, () => r() * 2 * s1)), b1: Array(nHid).fill(0),
    W2: Array.from({ length: nOut }, () => Array.from({ length: nHid }, () => r() * 2 * s2)), b2: Array(nOut).fill(0) };
}
export function forward(m, x) {
  const h = m.W1.map((w, j) => Math.max(0, m.b1[j] + w.reduce((s, v, i) => s + v * x[i], 0)));
  const z = m.W2.map((w, k) => m.b2[k] + w.reduce((s, v, j) => s + v * h[j], 0));
  const mx = Math.max(...z), e = z.map((v) => Math.exp(v - mx)), se = e.reduce((a, b) => a + b);
  return { h, p: e.map((v) => v / se) };
}
// Adam + 클래스 가중치(분야별 용어 수가 생명과학 8452 대 수학 1214로 치우쳐 있음) + L2
export function trainMLP(X, y, nOut, { hid = 64, epochs = 30, lr = 3e-3, l2 = 1e-4, bs = 32, seed = 7 } = {}) {
  const m = initMLP(X[0].length, hid, nOut, seed), cnt = Array(nOut).fill(0); y.forEach((k) => cnt[k]++);
  const cw = cnt.map((c) => (c ? X.length / (nOut * c) : 0));
  const keys = ['W1', 'b1', 'W2', 'b2'], M = {}, V = {}; let t = 0;
  const zeros = (a) => (Array.isArray(a[0]) ? a.map((r) => r.map(() => 0)) : a.map(() => 0));
  keys.forEach((k) => { M[k] = zeros(m[k]); V[k] = zeros(m[k]); });
  const r = rand(seed + 1), idx = X.map((_, i) => i);
  for (let ep = 0; ep < epochs; ep++) {
    idx.sort(() => r());
    for (let s = 0; s < idx.length; s += bs) {
      const G = {}; keys.forEach((k) => (G[k] = zeros(m[k])));
      const B = idx.slice(s, s + bs);
      for (const i of B) {
        const x = X[i], { h, p } = forward(m, x), w = cw[y[i]] / B.length;
        const dz = p.map((v, k) => (v - (k === y[i] ? 1 : 0)) * w);
        const dh = h.map((hv, j) => (hv > 0 ? dz.reduce((a, d, k) => a + d * m.W2[k][j], 0) : 0));
        dz.forEach((d, k) => { G.b2[k] += d; h.forEach((hv, j) => (G.W2[k][j] += d * hv)); });
        dh.forEach((d, j) => { if (!d) return; G.b1[j] += d; const g = G.W1[j]; for (let q = 0; q < x.length; q++) g[q] += d * x[q]; });
      }
      t++;
      const step = (P, Gk, Mk, Vk, i, reg) => { const g = Gk[i] + reg * P[i]; Mk[i] = 0.9 * Mk[i] + 0.1 * g; Vk[i] = 0.999 * Vk[i] + 0.001 * g * g;
        P[i] -= (lr * (Mk[i] / (1 - 0.9 ** t))) / (Math.sqrt(Vk[i] / (1 - 0.999 ** t)) + 1e-8); };
      for (const k of keys) {
        if (Array.isArray(m[k][0])) m[k].forEach((row, a) => row.forEach((_, b) => step(row, G[k][a], M[k][a], V[k][a], b, l2)));
        else m[k].forEach((_, a) => step(m[k], G[k], M[k], V[k], a, 0));
      }
    }
  }
  return m;
}

// 긴 보고서: 문장 묶음(청크)마다 분류해 확률 평균 (학습 입력이 짧아 통째로 넣지 않음)
export function chunks(md, max = 300) {
  const sents = md.replace(/[#>*`|_-]+/g, ' ').split(/(?<=[.!?。])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 5);
  const out = []; let cur = '';
  for (const s of sents) { if ((cur + s).length > max && cur) { out.push(cur); cur = ''; } cur += s + ' '; }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
export async function classifyField(model, md) {
  const E = await embed(chunks(md).length ? chunks(md) : [md]);
  const p = Array(FIELDS.length).fill(0); E.forEach((e) => forward(model, e).p.forEach((v, k) => (p[k] += v / E.length)));
  return FIELDS.map((f, k) => ({ field: f, p: p[k] })).sort((a, b) => b.p - a.p);
}

// 추출 요약: 문장 임베딩 유사도 그래프에 PageRank(TextRank), 원래 순서로 k문장
export async function summarize(md, k = 3) {
  const S = md.replace(/[#>*`|]+/g, ' ').split(/(?<=[.!?。다])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 15);
  if (S.length <= k) return S;
  const E = await embed(S), n = S.length;
  const W = E.map((a, i) => E.map((b, j) => (i === j ? 0 : Math.max(0, cos(a, b)))));
  let r = Array(n).fill(1 / n);
  const deg = W.map((row) => row.reduce((a, b) => a + b) || 1); // 행 합은 한 번만 (반복마다 다시 구하면 n³이라 긴 글에서 멈춤)
  for (let it = 0; it < 30; it++) r = r.map((_, i) => 0.15 / n + 0.85 * W.reduce((s, row, j) => s + (row[i] / deg[j]) * r[j], 0));
  return r.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, k).map((x) => x[1]).sort((a, b) => a - b).map((i) => S[i]);
}
