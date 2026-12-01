const completedStates = new Set(['COMPLETED','ACTIVATED','APPLIED','ACTIVE','DELIVERED','SENT']);
const failedStates = new Set(['FAILED','ABANDONED','DEAD_LETTER']);
const blockedStates = new Set(['BLOCKED','HELD','SKIPPED','UNCERTAIN']);

/** Summaries contain counts only. Employee IDs and error/payload text stay private. */
export function summarizeWorkerResult(body) {
  const counts = { inspected: 0, completed: 0, failed: 0, blocked: 0 };
  let recognized = false, invalid = false;
  const rows = Array.isArray(body) ? body : body && typeof body === 'object' && Array.isArray(body.results) ? body.results : undefined;
  if (rows) {
    recognized = true;
    if (rows.length > 1000) invalid = true;
    else for (const row of rows) {
      counts.inspected++;
      const status = typeof row?.status === 'string' ? row.status.toUpperCase() : '';
      if (completedStates.has(status)) counts.completed++;
      else if (failedStates.has(status)) counts.failed++;
      else if (blockedStates.has(status)) counts.blocked++;
      else invalid = true;
    }
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const fields = { inspected: ['inspected','jobs','claimed'], completed: ['completed','activated','applied','published','delivered'], failed: ['failed','abandoned'], blocked: ['blocked','held'] };
    for (const [target, names] of Object.entries(fields)) {
      let value = 0, found = false;
      for (const name of names) if (Object.hasOwn(body, name)) {
        recognized = true; found = true;
        if (!Number.isSafeInteger(body[name]) || body[name] < 0 || body[name] > 1000000) invalid = true;
        else value += body[name];
      }
      if (found) counts[target] = Math.max(counts[target], value);
    }
  }
  const outcome = invalid || !recognized ? 'unrecognized' : counts.failed ? 'failed' : counts.blocked ? 'blocked' : counts.completed ? 'worked' : 'idle';
  return { outcome, counts };
}
