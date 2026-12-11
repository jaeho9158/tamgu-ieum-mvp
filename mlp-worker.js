// 분야 후보 계산은 이 워커에서만 돈다(긴 글에서 화면이 멈추지 않게). 학생 글은 워커 안에서만 쓰고 밖으로 보내지 않음
// 워커에는 importmap이 안 먹어서, 라이브러리를 직접 받아 sha384를 확인한 뒤 blob으로 불러오고 engram.mjs의 bare import를 그 주소로 바꿔 끼운다
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
const SRI = 'xFDNfwR3J/vPYzGjMr1VSM8LHIcA+ii2Ha4x+6WAuISKpT9I0dxgF/mVQW+I0kSd';
const MAX = 3000; // 분류에는 앞부분만 (1만 자 전체는 단일 스레드에서 12초)
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
let ready = null;
const load = () => ready ??= (async () => {
  const lib = await (await fetch(LIB)).arrayBuffer();
  if (b64(await crypto.subtle.digest('SHA-384', lib)) !== SRI) throw new Error('library hash mismatch');
  const libUrl = URL.createObjectURL(new Blob([lib], { type: 'text/javascript' }));
  // 워커엔 window가 없어 Node 분기로 빠지므로, 브라우저 분기를 타게 판별식도 바꿔 끼움
  const src = (await (await fetch('engram.mjs')).text()).replace("from '@huggingface/transformers'", `from '${libUrl}'`).replace("typeof window === 'undefined'", 'false');
  const m = await import(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  const model = await (await fetch('models/field-mlp-v2.json')).json();
  return { m, model };
})().catch((e) => { ready = null; throw e; });
self.onmessage = async ({ data }) => {
  try {
    const { m, model } = await load();
    const top = (await m.classifyField(model, String(data.md).slice(0, MAX))).slice(0, 2);
    self.postMessage({ id: data.id, top });
  } catch (e) { self.postMessage({ id: data.id, error: String(e) }); }
};
