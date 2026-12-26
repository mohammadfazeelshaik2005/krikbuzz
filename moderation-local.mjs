// Local lightweight toxicity moderation using Transformers.js (Node.js only — never bundled into Cloudflare Worker).
// Runs ONNX inference inside a single reusable worker thread so the simulator and WebSocket hub stay unblocked.
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const workerScript = resolve(dirname(fileURLToPath(import.meta.url)), 'moderation-worker.mjs');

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

export function createLocalModerator(env = {}) {
  const enabledFlag = String(env.LOCAL_MODERATION_ENABLED ?? 'true').toLowerCase();
  const enabled = enabledFlag !== 'false' && enabledFlag !== '0';
  const useWorker = String(env.LOCAL_MODERATION_WORKER ?? 'true').toLowerCase() !== 'false';
  const allowDownload = String(env.LOCAL_MODERATION_ALLOW_DOWNLOAD ?? 'true').toLowerCase() !== 'false';
  const modelId = String(env.LOCAL_MODERATION_MODEL || 'Xenova/toxic-bert').trim();
  const cacheDir = resolve(env.TRANSFORMERS_CACHE || 'data/hf-cache');
  const blockThreshold = Math.min(0.99, Math.max(0.5, Number(env.LOCAL_MOD_BLOCK_THRESHOLD) || 0.82));
  const allowThreshold = Math.min(blockThreshold - 0.05, Math.max(0.01, Number(env.LOCAL_MOD_ALLOW_THRESHOLD) || 0.36));
  const retryCooldownMs = Math.min(300000, Math.max(2000, Number(env.LOCAL_MODERATION_RETRY_COOLDOWN_MS) || 30000));
  const maxRequestTimeoutMs = Math.min(60000, Math.max(2000, Number(env.LOCAL_MODERATION_TIMEOUT_MS) || 25000));

  let closed = false;
  let worker = null;
  let reqSeq = 0;
  const pending = new Map();

  let classifier = null;
  let loadPromise = null;
  let retryAfter = 0;
  let loadFailed = false;
  let loaded = false;
  let lastError = null;
  let loadMs = 0;

  const stats = {
    enabled,
    useWorker,
    model: modelId,
    cacheDir,
    loaded: false,
    loading: false,
    loadFailed: false,
    loadMs: 0,
    calls: 0,
    allowed: 0,
    blocked: 0,
    uncertain: 0,
    errors: 0,
    totalLatencyMs: 0
  };

  function rejectAllPending(reason) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.resolve({ decision: 'UNAVAILABLE', reason });
      pending.delete(id);
    }
  }

  function ensureWorker() {
    if (worker || closed) return worker;
    const w = new Worker(workerScript);
    w.unref?.();
    w.on('message', (msg) => {
      const entry = pending.get(msg?.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if (msg.loadMs) {
        loadMs = msg.loadMs;
        stats.loadMs = msg.loadMs;
      }
      if (msg.type === 'warmup_done') {
        if (msg.ok) {
          loaded = true;
          loadFailed = false;
          retryAfter = 0;
          lastError = null;
          stats.loaded = true;
          stats.loadFailed = false;
        } else {
          loadFailed = true;
          retryAfter = Date.now() + retryCooldownMs;
          stats.loadFailed = true;
          stats.errors++;
          lastError = msg.error || 'warmup_failed';
        }
        entry.resolve({ ok: msg.ok, loadMs: msg.loadMs || 0, error: msg.error || null });
        return;
      }
      if (msg.ok) {
        loaded = true;
        loadFailed = false;
        retryAfter = 0;
        lastError = null;
        stats.loaded = true;
        stats.loadFailed = false;
      } else if (msg.reason) {
        lastError = msg.reason;
      }
      entry.resolve(msg);
    });
    w.on('error', (err) => {
      stats.errors++;
      lastError = String(err?.message || err).slice(0, 180);
      loadFailed = true;
      loaded = false;
      retryAfter = Date.now() + retryCooldownMs;
      stats.loaded = false;
      stats.loadFailed = true;
      console.error(JSON.stringify({ event: 'local_moderation_worker_error', model: modelId, detail: lastError }));
      if (worker === w) worker = null;
      rejectAllPending(lastError);
    });
    w.on('exit', (code) => {
      if (worker === w) worker = null;
      if (!closed && code !== 0) {
        loaded = false;
        stats.loaded = false;
        rejectAllPending('worker_exit_' + code);
      }
    });
    worker = w;
    return w;
  }

  function callWorker(payload, timeoutMs = maxRequestTimeoutMs) {
    return new Promise((resolve) => {
      const w = ensureWorker();
      if (!w) {
        resolve({ ok: false, decision: 'UNAVAILABLE', reason: 'closed' });
        return;
      }
      const id = ++reqSeq;
      const timer = setTimeout(() => {
        pending.delete(id);
        stats.errors++;
        lastError = 'local_moderation_timeout';
        resolve({ ok: false, decision: 'UNAVAILABLE', reason: 'timeout' });
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, timer });
      try {
        w.postMessage({ ...payload, id });
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        stats.errors++;
        lastError = String(e?.message || e).slice(0, 180);
        resolve({ ok: false, decision: 'UNAVAILABLE', reason: lastError });
      }
    });
  }

  async function ensureLoadedInProcess() {
    if (!enabled || closed) return null;
    if (classifier) return classifier;
    if (Date.now() < retryAfter) return null;
    if (loadPromise) return loadPromise;
    stats.loading = true;
    loadPromise = (async () => {
      const t0 = performance.now();
      try {
        mkdirSync(cacheDir, { recursive: true });
        const { pipeline, env: tfEnv } = await import('@huggingface/transformers');
        tfEnv.cacheDir = cacheDir;
        tfEnv.allowRemoteModels = allowDownload;
        classifier = await pipeline('text-classification', modelId, {
          dtype: 'q8',
          top_k: null
        });
        loadMs = Math.round(performance.now() - t0);
        loaded = true;
        loadFailed = false;
        retryAfter = 0;
        lastError = null;
        stats.loaded = true;
        stats.loadFailed = false;
        stats.loadMs = loadMs;
        return classifier;
      } catch (e) {
        loadFailed = true;
        loaded = false;
        retryAfter = Date.now() + retryCooldownMs;
        stats.loadFailed = true;
        stats.loaded = false;
        stats.errors++;
        lastError = String(e?.message || e).slice(0, 180);
        console.error(JSON.stringify({ event: 'local_moderation_load_error', model: modelId, detail: lastError }));
        return null;
      } finally {
        stats.loading = false;
        loadPromise = null;
      }
    })();
    return loadPromise;
  }

  async function warmup() {
    if (!enabled || closed) return false;
    if (loaded) return true;
    if (Date.now() < retryAfter) return false;
    if (useWorker) {
      if (loadPromise) return loadPromise;
      stats.loading = true;
      loadPromise = callWorker({
        type: 'warmup',
        modelId,
        cacheDir,
        allowDownload
      }, 60000).then((res) => {
        if (!res?.ok) {
          console.error(JSON.stringify({ event: 'local_moderation_load_error', model: modelId, detail: res?.error || res?.reason || 'warmup_failed' }));
          return false;
        }
        return true;
      }).finally(() => {
        stats.loading = false;
        loadPromise = null;
      });
      return loadPromise;
    }
    return Boolean(await ensureLoadedInProcess());
  }

  async function classify(text) {
    if (!enabled || closed) return { decision: 'UNAVAILABLE', reason: closed ? 'closed' : 'disabled' };
    if (!loaded && Date.now() < retryAfter) return { decision: 'UNAVAILABLE', reason: lastError || 'cooldown' };
    if (useWorker) {
      const res = await callWorker({
        type: 'classify',
        text: String(text || '').slice(0, 300),
        modelId,
        cacheDir,
        allowDownload,
        blockThreshold,
        allowThreshold
      });
      if (!res?.ok || res.decision === 'UNAVAILABLE') {
        stats.errors++;
        return { decision: 'UNAVAILABLE', reason: res?.reason || lastError || 'worker_error' };
      }
      const latencyMs = Number(res.latencyMs) || 0;
      stats.calls++;
      stats.totalLatencyMs += latencyMs;
      if (res.decision === 'BLOCK') { stats.blocked++; return { decision: 'BLOCK', score: res.score, label: res.label, latencyMs, source: 'local' }; }
      if (res.decision === 'ALLOW') { stats.allowed++; return { decision: 'ALLOW', score: res.score, label: res.label, latencyMs, source: 'local' }; }
      stats.uncertain++;
      return { decision: 'UNCERTAIN', score: res.score, label: res.label, latencyMs, source: 'local' };
    }

    const clf = await ensureLoadedInProcess();
    if (!clf) return { decision: 'UNAVAILABLE', reason: lastError || 'load_failed' };
    const t0 = performance.now();
    try {
      const raw = await clf(String(text || '').slice(0, 300), { top_k: null });
      const latencyMs = performance.now() - t0;
      const checked = validateScores(raw);
      if (!checked.valid) {
        stats.errors++;
        return { decision: 'UNAVAILABLE', reason: checked.reason };
      }
      const { maxScore, topLabel } = checked;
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

  async function close() {
    closed = true;
    rejectAllPending('closed');
    if (worker) {
      const w = worker;
      worker = null;
      await w.terminate().catch(() => {});
    }
  }

  function getStats() {
    const mem = process.memoryUsage();
    return {
      ...stats,
      loaded,
      loadFailed,
      loadMs,
      workerActive: Boolean(worker),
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

  return { enabled: () => enabled, warmup, classify, close, getStats };
}
