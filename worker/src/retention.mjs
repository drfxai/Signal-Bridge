// Signal retention law (owner rule, 2026-12-22):
// - A PENDING command older than 5 minutes is deleted, never delivered.
// - Signal history keeps only the latest 100 records per agent/connection.
// License, user, payment and trial records are never touched here.
export const PENDING_TTL_MINUTES = 5;
export const HISTORY_LIMIT = 100;

const STATEMENTS = [
  // 1. Delete stale PENDING commands (all source types, incl. MANAGE/TEST).
  `DELETE FROM commands
    WHERE status='PENDING'
      AND created_at <= datetime('now','-${PENDING_TTL_MINUTES} minutes')`,
  // 2. Keep only the latest 100 commands per agent.
  `DELETE FROM commands WHERE id IN (
     SELECT id FROM (
       SELECT id, ROW_NUMBER() OVER (PARTITION BY agent_id ORDER BY created_at DESC, id DESC) AS rn
       FROM commands
     ) WHERE rn > ${HISTORY_LIMIT}
   )`,
  // 3. Keep only the latest 100 raw telegram updates per connection.
  `DELETE FROM telegram_updates WHERE id IN (
     SELECT id FROM (
       SELECT id, ROW_NUMBER() OVER (PARTITION BY connection_id ORDER BY received_at DESC, id DESC) AS rn
       FROM telegram_updates
     ) WHERE rn > ${HISTORY_LIMIT}
   )`,
  // 4. Keep only the latest 100 received (TradingView) signals per connection.
  `DELETE FROM received_signals WHERE id IN (
     SELECT id FROM (
       SELECT id, ROW_NUMBER() OVER (PARTITION BY connection_id ORDER BY received_at DESC, id DESC) AS rn
       FROM received_signals
     ) WHERE rn > ${HISTORY_LIMIT}
   )`,
];

export async function cleanupSignalHistory(env) {
  if (!env?.DB) return {deleted: 0};
  let deleted = 0;
  for (const sql of STATEMENTS) {
    const result = await env.DB.prepare(sql).run();
    deleted += Number(result?.meta?.changes) || 0;
  }
  return {deleted};
}
