/** Sequential bounded work; one endpoint cannot starve unrelated jobs. */
export async function runWorkerSweep(jobs, invoke, shouldStop = () => false) {
  const results = [];
  for (const [path, secret] of jobs) {
    if (shouldStop()) break;
    if (!secret?.trim()) {
      results.push({ path, ok: false, skipped: true });
      continue;
    }
    try {
      const summary = await invoke(path, secret);
      results.push({ path, ok: !summary || ['worked','idle'].includes(summary.outcome), ...(summary ? { summary } : {}) });
    }
    catch { results.push({ path, ok: false }); }
  }
  return results;
}
