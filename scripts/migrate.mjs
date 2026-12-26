import { createPostgresDb, resolveMigrationUrl, redactDbError } from '../db/adapter.mjs';

try {
  const target = await resolveMigrationUrl(process.env);
  console.log(`Connecting via ${target.source} (${target.info.host}:${target.info.port}, pooler=${target.info.isSupabasePooler})...`);
  const db = await createPostgresDb(target.raw, { runMigration: true, maxPool: 2 });

  const tables = await db.all(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('users','sessions','balls','predictions','chat','ai_conversations','commentary_jobs') ORDER BY table_name"
  );
  console.log(`Verified tables (${tables.length}/7):`, tables.map(t => t.table_name).join(', '));

  // Verify read/write safely inside a rolled-back transaction (preserves existing records, leaves zero test rows).
  await db.rawClient.begin(async tx => {
    const sid = '__migration_rw_check_' + Date.now();
    await tx.unsafe(
      'INSERT INTO ai_conversations(session_id, role, text, created_at) VALUES ($1, $2, $3, $4)',
      [sid, 'user', 'connectivity-check', Date.now()]
    );
    const read = await tx.unsafe('SELECT COUNT(*) AS n FROM ai_conversations WHERE session_id = $1', [sid]);
    if (Number(read[0]?.n) !== 1) throw new Error('Read-after-write verification failed.');
    throw Object.assign(new Error('ROLLBACK_CHECK'), { isCheckRollback: true });
  }).catch(e => {
    if (!e?.isCheckRollback) throw e;
  });
  console.log('Read/write transactional check: PASSED (rolled back cleanly).');

  const counts = {};
  for (const name of ['users', 'balls', 'predictions', 'chat', 'ai_conversations']) {
    const r = await db.first(`SELECT COUNT(*) AS n FROM ${name}`);
    counts[name] = r?.n ?? 0;
  }
  console.log('Existing row counts:', counts);
  await db.close();
} catch (e) {
  console.error('Migration failed:', redactDbError(e));
  process.exit(1);
}
