const base = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
const modelURL = "https://huggingface.co/willwade/mms-tts-multilingual-models-onnx/resolve/main/fij/model.onnx";
const hash = "e961adb930756d708ad4aba80370b397c289595798c4bb865f383c404dd778bc";
let session, tokens;
async function prepare() {
  if (session) return;
  importScripts(`${base}ort.wasm.min.js`);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = base;
  const [r, v] = await Promise.all([fetch(modelURL), fetch("/admin/language-buddy/tokens.txt")]);
  if (!r.ok || !v.ok) throw Error();
  const buf = await r.arrayBuffer();
  if (buf.byteLength !== 114015492) throw Error();
  const tag = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  if (tag !== hash) throw Error();
  tokens = new Map(
    (await v.text())
      .trimEnd()
      .split(/\r?\n/)
      .map((l) => [l.slice(0, l.lastIndexOf(" ")), Number(l.slice(l.lastIndexOf(" ") + 1))]),
  );
  session = await ort.InferenceSession.create(buf, { executionProviders: ["wasm"] });
}
function wave(samples) {
  const n = samples.length;
  if (n < 1000 || n > 1000000) throw Error();
  let peak = 1;
  for (const y of samples) {
    if (!Number.isFinite(y)) throw Error();
    peak = Math.max(peak, Math.abs(y) / 0.9);
  }
  const b = new ArrayBuffer(44 + n * 2),
    v = new DataView(b);
  const a = (p, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i));
  };
  a(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  a(8, "WAVE");
  a(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true);
  v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  a(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + 2 * i, (samples[i] * 32767) / peak, true);
  return b;
}
self.onmessage = async (e) => {
  const { id, type, text } = e.data;
  try {
    if (type === "prepare") {
      await prepare();
      postMessage({ id, ok: true });
      return;
    }
    if (type !== "speak" || !session || typeof text !== "string" || text.length > 600) throw Error();
    const string = text.replaceAll("’", "'");
    const sentences =
      typeof Intl.Segmenter === "function"
        ? Array.from(new Intl.Segmenter("fj", { granularity: "sentence" }).segment(string), (x) => x.segment)
        : string.split(/(?<=[.!?])\s+/u);
    const long = (a, d) => new ort.Tensor("int64", BigInt64Array.from(a, BigInt), d);
    const scalar = (x) => new ort.Tensor("float32", Float32Array.of(x), [1]);
    const tracks = [];
    for (const sentence of sentences) {
      const ids = [0];
      let letters = 0;
      for (const c of sentence.trim().toLowerCase())
        if (tokens.has(c)) {
          ids.push(tokens.get(c), 0);
          if (/\p{L}/u.test(c)) letters++;
        }
      if (!letters) continue;
      const output = await session.run({
        x: long(ids, [1, ids.length]),
        x_length: long([ids.length], [1]),
        noise_scale: scalar(0.667),
        length_scale: scalar(1),
        noise_scale_w: scalar(0.8),
      });
      tracks.push(output[session.outputNames[0]].data);
    }
    if (!tracks.length) throw Error();
    const gap = 5600; // 350 ms at the model's 16 kHz sample rate
    const total = tracks.reduce((sum, track) => sum + track.length, 0) + (tracks.length - 1) * gap;
    if (total > 1000000) throw Error();
    const samples = new Float32Array(total);
    let offset = 0;
    for (const track of tracks) {
      samples.set(track, offset);
      offset += track.length + gap;
    }
    const b = wave(samples);
    postMessage({ id, ok: true, audio: b }, [b]);
  } catch {
    postMessage({ id, ok: false });
  }
};
