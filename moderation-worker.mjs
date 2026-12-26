// Dedicated Node.js worker thread for @huggingface/transformers local moderation.
// Keeps model initialization and ONNX inference off the main event loop.
import { parentPort } from 'node:worker_threads';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

let classifier = null;
let loadedModel = null;
let loadMs = 0;

function validateScores(raw) {
  const list = Array.isArray(raw?.[0]) ? raw[0] : (Array.isArray(raw) ? raw : []);
  if (!list.length) return { valid: false, reason: 'empty_output' };
  let maxScore = -1;
  let topLabel = 'none';
  for (const item of list) {
    const score = Number(item?.score);
    if (!Number.isFinite(score) || score < 0 || score > 1) {
      return { valid: false, reason: 'invalid_score' };
    }
    if (score > maxScore) {
      maxScore = score;
      topLabel = String(item?.label || 'unknown');
    }
  }
  return { valid: true, maxScore, topLabel };
}

async function ensureModel({ modelId, cacheDir, allowDownload }) {
  if (classifier && loadedModel === modelId) return { ok: true, loadMs, cached: true };
  const t0 = performance.now();
  const absCache = resolve(cacheDir || 'data/hf-cache');
  mkdirSync(absCache, { recursive: true });
  const { pipeline, env: tfEnv } = await import('@huggingface/transformers');
  tfEnv.cacheDir = absCache;
  tfEnv.allowRemoteModels = allowDownload !== false;
  classifier = await pipeline('text-classification', modelId, {
    dtype: 'q8',
    top_k: null
  });
  loadedModel = modelId;
  loadMs = Math.round(performance.now() - t0);
  return { ok: true, loadMs, cached: false };
}

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'warmup') {
    try {
      const info = await ensureModel(msg);
      parentPort.postMessage({ type: 'warmup_done', id: msg.id, ok: true, loadMs: info.loadMs });
    } catch (e) {
      parentPort.postMessage({
        type: 'warmup_done',
        id: msg.id,
        ok: false,
        error: String(e?.message || e).slice(0, 220)
      });
    }
    return;
  }

  if (msg.type === 'classify') {
    try {
      const info = await ensureModel(msg);
      const t0 = performance.now();
      const raw = await classifier(String(msg.text || '').slice(0, 300), { top_k: null });
      const latencyMs = performance.now() - t0;
      const checked = validateScores(raw);
      if (!checked.valid) {
        parentPort.postMessage({
          type: 'result',
          id: msg.id,
          ok: true,
          decision: 'UNAVAILABLE',
          reason: checked.reason,
          loadMs: info.loadMs,
          latencyMs: +latencyMs.toFixed(2)
        });
        return;
      }
      const { maxScore, topLabel } = checked;
      let decision = 'UNCERTAIN';
      if (maxScore >= msg.blockThreshold) decision = 'BLOCK';
      else if (maxScore <= msg.allowThreshold) decision = 'ALLOW';
      parentPort.postMessage({
        type: 'result',
        id: msg.id,
        ok: true,
        decision,
        score: +maxScore.toFixed(4),
        label: topLabel,
        loadMs: info.loadMs,
        latencyMs: +latencyMs.toFixed(2),
        source: 'local'
      });
    } catch (e) {
      parentPort.postMessage({
        type: 'result',
        id: msg.id,
        ok: false,
        decision: 'UNAVAILABLE',
        reason: String(e?.message || e).slice(0, 220)
      });
    }
  }
});
