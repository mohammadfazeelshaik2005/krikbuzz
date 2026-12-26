import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import dns from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function redactDbError(errOrMsg) {
  const msg = String(errOrMsg?.message ?? errOrMsg ?? '');
  return msg
    .replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://[redacted]@')
    .replace(/password=[^\s&;]+/gi, 'password=[redacted]');
}

export function parseDbUrlSafe(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') throw new Error('DATABASE_URL is missing.');
  try {
    const u = new URL(rawUrl.trim());
    if (!/^postgres(?:ql)?:$/i.test(u.protocol)) {
      throw new Error('DATABASE_URL must start with postgresql:// or postgres://');
    }
    return {
      url: u,
      host: u.hostname,
      port: Number(u.port) || 5432,
      isLocal: /^(localhost|127\.0\.0\.1|::1)$/i.test(u.hostname),
      isSupabaseDirect: /^db\.[^.]+\.supabase\.co$/i.test(u.hostname),
      isSupabasePooler: /\.pooler\.supabase\.com$/i.test(u.hostname),
      sslMode: (u.searchParams.get('sslmode') || '').toLowerCase()
    };
  } catch (e) {
    throw new Error(
      'Invalid PostgreSQL connection URI. If your password contains special characters (@ # ? / : % &), URL-encode them first. Detail: ' +
        redactDbError(e)
    );
  }
}

export function classifyDbError(err, info = {}) {
  const code = err?.code || '';
  const msg = redactDbError(err);
  const host = info.host || 'unknown host';

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    const hint = info.isSupabaseDirect
      ? ' This looks like a Supabase Direct hostname (IPv6-only on many projects). Use the Supabase Session Pooler URI (port 5432, aws-*-*.pooler.supabase.com) in DATABASE_URL.'
      : ' Check that the hostname is spelled correctly and that your Supabase project is not paused.';
    return new Error(`Database DNS lookup failed (${code}) for ${host}.${hint}`);
  }
  if (code === '28P01' || code === '28000' || /password authentication failed/i.test(msg)) {
    return new Error(
      'Database authentication failed. Verify the username (postgres.<project-ref> for Supabase Pooler) and URL-encode any special characters in the password.'
    );
  }
  if (/tenant or user not found/i.test(msg)) {
    return new Error(
      `Supabase Pooler rejected the tenant/user on ${host}. Ensure the username is postgres.<project-ref> and matches the exact pooler region host from Supabase Dashboard → Connect.`
    );
  }
  if (code === 'ETIMEDOUT' || code === 'CONNECT_TIMEOUT' || code === 'ECONNREFUSED' || /timeout|ETIMEDOUT/i.test(msg)) {
    return new Error(
      `Database connection timed out or was refused by ${host}:${info.port || 5432}. Check whether the Supabase project is paused, verify firewall/network access, and confirm port 5432 (Session Pooler) or 6543 (Transaction Pooler).`
    );
  }
  if (/self.?signed|certificate|ssl/i.test(msg)) {
    return new Error(
      `Database SSL error connecting to ${host}: ${msg}. Ensure SSL is enabled securely (do not disable TLS on public hosts).`
    );
  }
  return new Error(`Database connection error (${code || 'unknown'}) on ${host}: ${msg}`);
}

export async function verifyDns(host) {
  try {
    return await dns.lookup(host, { family: 4 });
  } catch {
    return await dns.lookup(host);
  }
}

export async function resolveMigrationUrl(env = process.env) {
  const candidates = [];
  if (env.DIRECT_DATABASE_URL && !/^your_/i.test(env.DIRECT_DATABASE_URL.trim())) {
    candidates.push({ name: 'DIRECT_DATABASE_URL', raw: env.DIRECT_DATABASE_URL.trim() });
  }
  if (env.DATABASE_URL && !/^your_/i.test(env.DATABASE_URL.trim())) {
    candidates.push({ name: 'DATABASE_URL', raw: env.DATABASE_URL.trim() });
  }
  if (!candidates.length) {
    throw new Error('Neither DIRECT_DATABASE_URL nor DATABASE_URL is configured. Add your Supabase Session Pooler URI to .env.');
  }
  let lastErr = null;
  for (const c of candidates) {
    const info = parseDbUrlSafe(c.raw);
    try {
      await verifyDns(info.host);
      return { source: c.name, raw: c.raw, info };
    } catch (e) {
      lastErr = classifyDbError(e, info);
      if (candidates.length > 1) {
        console.warn(`Skipping ${c.name} (${info.host}): ${lastErr.message}`);
      }
    }
  }
  throw lastErr;
}

function toPgPlaceholders(sqlText) {
  let idx = 0;
  let inSingle = false;
  let out = '';
  for (let i = 0; i < sqlText.length; i++) {
    const ch = sqlText[i];
    if (ch === "'") {
      if (inSingle && sqlText[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === '?' && !inSingle) {
      idx++;
      out += '$' + idx;
    } else {
      out += ch;
    }
  }
  return out;
}

function adaptSqlForPg(sqlText) {
  let s = sqlText.trim();
  if (/^INSERT\s+OR\s+IGNORE\s+INTO\s+/i.test(s)) {
    s = s.replace(/^INSERT\s+OR\s+IGNORE\s+INTO\s+/i, 'INSERT INTO ');
    if (!/ON\s+CONFLICT/i.test(s)) s += ' ON CONFLICT DO NOTHING';
  }
  return toPgPlaceholders(s);
}

export async function createPostgresDb(databaseUrl, { runMigration = true, maxPool = null } = {}) {
  const info = parseDbUrlSafe(databaseUrl);
  if (!info.isLocal) {
    try {
      await verifyDns(info.host);
    } catch (e) {
      throw classifyDbError(e, info);
    }
  }

  // Supabase Pooler (both 5432 Session Pooler & 6543 Transaction Pooler) uses prepare: false safely.
  const usePrepareFalse = info.isSupabasePooler || info.port === 6543;
  const sslOption = info.isLocal || info.sslMode === 'disable' ? false : 'require';
  const client = postgres(databaseUrl.trim(), {
    max: maxPool ?? (Number(process.env.PG_POOL_MAX) || 10),
    idle_timeout: 20,
    connect_timeout: 15,
    prepare: !usePrepareFalse,
    ssl: sslOption
  });
  const orm = drizzle(client, { schema });

  try {
    await client`SELECT 1`;
    if (runMigration) {
      const migrationSql = readFileSync(resolve(root, 'drizzle/pg/0000_init.sql'), 'utf8');
      const statements = migrationSql
        .split('--> statement-breakpoint')
        .map(x => x.trim())
        .filter(Boolean);
      for (const stmt of statements) {
        await client.unsafe(stmt);
      }
    }
  } catch (e) {
    await client.end({ timeout: 2 }).catch(() => {});
    throw classifyDbError(e, info);
  }

  // Restore camelCase aliases folded to lowercase by PostgreSQL and normalize BIGINT strings.
  const aliasMap = {
    userid: 'userId',
    createdat: 'createdAt',
    actualbucket: 'actualBucket',
    sourceseq: 'sourceSeq',
    showsnapshot: 'showSnapshot',
    snapshotjson: 'snapshotJson'
  };
  function normalizeRow(row) {
    if (!row) return null;
    const out = {};
    for (const [rawKey, v] of Object.entries(row)) {
      const k = aliasMap[rawKey] ?? rawKey;
      if (typeof v === 'bigint') out[k] = Number(v);
      else if (
        typeof v === 'string' &&
        /^(id|createdAt|created_at|expires|points|predictions|correct|n|seq|innings|over|sourceSeq|source_seq|showSnapshot|show_snapshot)$/i.test(k) &&
        /^-?\d+$/.test(v)
      ) {
        out[k] = Number(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  return {
    dialect: 'postgres',
    drizzle: orm,
    schema,
    info: { host: info.host, port: info.port, pooler: info.isSupabasePooler, ssl: Boolean(sslOption) },
    rawClient: client,
    first: async (sqlText, ...args) => {
      const rows = await client.unsafe(adaptSqlForPg(sqlText), args);
      return normalizeRow(rows[0] ?? null);
    },
    all: async (sqlText, ...args) => {
      const rows = await client.unsafe(adaptSqlForPg(sqlText), args);
      return rows.map(normalizeRow);
    },
    run: async (sqlText, ...args) => {
      let adapted = adaptSqlForPg(sqlText);
      const isAutoIdInsert = /^INSERT\s+INTO\s+(?:chat|ai_conversations)\b/i.test(adapted) && !/\bRETURNING\b/i.test(adapted);
      if (isAutoIdInsert) adapted += ' RETURNING id';
      const rows = await client.unsafe(adapted, args);
      return {
        changes: Number(rows.count ?? rows.length ?? 0),
        lastRowId: rows[0]?.id !== undefined ? Number(rows[0].id) : 0
      };
    },
    close: async () => {
      await client.end({ timeout: 5 });
    }
  };
}
