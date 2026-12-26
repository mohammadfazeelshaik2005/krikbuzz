// Local lightweight toxicity moderation using Transformers.js (Node.js only — never bundled into Cloudflare Worker).
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export function createLocalModerator(env = {}) {
  const enabledFlag = String(env.LOCAL_MODERATION_ENABLED ?? 'true').toLowerCase();
  const enabled = enabledFlag !== 'false' && enabledFlag !== '0';
  const modelId = String(env.LOCAL_MODERATION_MODEL || 'Xenova/toxic-bert').trim();
  const cacheDir = resolve(env.TRANSFORMERS_CACHE || 'data/hf-cache');
  const blockThreshold = Math.min(0.99, Math.max(0.5, Number(env.LOCAL_MOD_BLOCK_THRESHOLD) || 0.82));
  const allowThreshold = Math.min(blockThreshold - 0.05, Math.max(0.01, Number(env.LOCAL_MOD_ALLOW_THRESHOLD) || 0.36));

  let classifier = null;
  let loadPromise = null;
  let loadFailed = false;
  let lastError = null;
  let loadMs = 0;

  const stats = {
    enabled,
    model: modelId,
    loaded: false,
    loadFailed: false,
    loadMs: 0,
    calls: 0,
    allowed: 0,
    blocked: 0,
    uncertain: 0,
    errors: 0,
    totalLatencyMs: 0
  };

  async function ensureLoaded() {
    if (!enabled || loadFailed) return null;
    if (classifier) return classifier;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      const t0 = performance.now();
      try {
        mkdirSync(cacheDir, { recursive: true });
        const { pipeline, env: tfEnv } = await import('@huggingface/transformers');
        tfEnv.cacheDir = cacheDir;
        tfEnv.allowRemoteModels = String(env.LOCAL_MODERATION_ALLOW_DOWNLOAD ?? 'true') !== 'false';
        classifier = await pipeline('text-classification', modelId, {
          dtype: 'q8',
          top_k: null
        });
        loadMs = Math.round(performance.now() - t0);
        stats.loaded = true;
        stats.loadMs = loadMs;
        return classifier;
      } catch (e) {
        loadFailed = true;
        stats.loadFailed = true;
        stats.errors++;
        lastError = String(e?.message || e).slice(0, 180);
        console.error(JSON.stringify({ event: 'local_moderation_load_error', model: modelId, detail: lastError }));
        return null;
      } finally {
        loadPromise = null;
      }
    })();
    return loadPromise;
  }

  async function classify(text) {
    if (!enabled) return { decision: 'UNAVAILABLE', reason: 'disabled' };
    const clf = await ensureLoaded();
    if (!clf) return { decision: 'UNAVAILABLE', reason: lastError || 'load_failed' };
    const t0 = performance.now();
    try {
      // Truncate safely to protect CPU/RAM latency.
      const raw = await clf(String(text || '').slice(0, 300), { top_k: null });
      const latencyMs = performance.now() - t0;
      const list = Array.isArray(raw?.[0]) ? raw[0] : (Array.isArray(raw) ? raw : []);
      let maxScore = 0;
      let topLabel = 'none';
      for (const item of list) {
        const s = Number(item?.score) || 0;
        if (s > maxScore) {
          maxScore = s;
          topLabel = String(item?.label || 'unknown');
        }
      }
      stats.calls++;
      stats.totalLatencyMs += latencyMs;
      if (maxScore >= blockThreshold) {
        stats.blocked++;
        return { decision: 'BLOCK', score: +maxScore.toFixed(4), label: topLabel, latencyMs: +latencyMs.toFixed(2), source: 'local' };
      }
      if (maxScore <= allowThreshold) {
        stats.allowed++;
        return { decision: 'ALLOW', score: +maxScore.toFixed(4), label: topLabel, latencyMs: +latencyMs.toFixed(2), source: 'local' };
      }
      stats.uncertain++;
      return { decision: 'UNCERTAIN', score: +maxScore.toFixed(4), label: topLabel, latencyMs: +latencyMs.toFixed(2), source: 'local' };
    } catch (e) {
      stats.errors++;
      lastError = String(e?.message || e).slice(0, 180);
      return { decision: 'UNAVAILABLE', reason: lastError };
    }
  }

  function getStats() {
    const mem = process.memoryUsage();
    return {
      ...stats,
      blockThreshold,
      allowThreshold,
      avgLatencyMs: stats.calls ? +(stats.totalLatencyMs / stats.calls).toFixed(2) : 0,
      lastError,
      processMemoryMb: {
        rss: +(mem.rss / 1048576).toFixed(1),
        heapUsed: +(mem.heapUsed / 1048576).toFixed(1)
      }
    };
  }

  return { enabled: () => enabled, warmup: ensureLoaded, classify, getStats };
}
