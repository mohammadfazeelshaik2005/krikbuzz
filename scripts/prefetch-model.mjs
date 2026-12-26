// Pre-downloads and smoke-tests the quantized local toxicity model during Docker build.
// Fails fast if ONNX Runtime or the model cannot initialize on the target OS/architecture.
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const modelId = String(process.env.LOCAL_MODERATION_MODEL || 'Xenova/toxic-bert').trim();
const cacheDir = resolve(process.env.TRANSFORMERS_CACHE || 'data/hf-cache');

mkdirSync(cacheDir, { recursive: true });

const t0 = performance.now();
const { pipeline, env: tfEnv } = await import('@huggingface/transformers');
tfEnv.cacheDir = cacheDir;
tfEnv.allowRemoteModels = true;

const classifier = await pipeline('text-classification', modelId, {
  dtype: 'q8',
  top_k: null
});
const loadMs = Math.round(performance.now() - t0);

const raw = await classifier('hello everyone', { top_k: null });
const list = Array.isArray(raw?.[0]) ? raw[0] : (Array.isArray(raw) ? raw : []);
if (!list.length) {
  throw new Error('Smoke inference returned empty classification output');
}
let maxScore = 0;
let topLabel = 'none';
for (const item of list) {
  const s = Number(item?.score);
  if (!Number.isFinite(s) || s < 0 || s > 1) {
    throw new Error('Smoke inference returned invalid score: ' + String(item?.score));
  }
  if (s > maxScore) {
    maxScore = s;
    topLabel = String(item?.label || 'unknown');
  }
}

console.log(JSON.stringify({
  event: 'local_model_prefetched',
  model: modelId,
  cacheDir,
  loadMs,
  smokeLabel: topLabel,
  smokeScore: +maxScore.toFixed(4)
}));
