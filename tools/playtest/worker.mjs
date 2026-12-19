// Peakside playtest — worker process. Forked by run.mjs (one process per worker: every game overrides Math.random
// globally and installs module hooks, so games must not share a process).
// Protocol: parent -> {id, job} (job = runGame options) ; child -> {id, record}. {type:'stop'} or a closed IPC channel ends it.
import { runGame } from './game-runner.mjs';

process.on('message', async (msg) => {
  if (msg === 'stop' || msg?.type === 'stop') { process.exit(0); return; }
  if (!msg || msg.id == null) return;
  let record;
  try { record = await runGame(msg.job); } catch (e) {
    record = { key: `${msg.job?.map}/${msg.job?.strategy}/${msg.job?.seed}`, ...msg.job, ok: false, error: `worker: ${e.message}`,
      exceptions: [], weeks: [], seasons: [], assets: [], log: [], ms: 0, simMs: 0, botMs: 0 };
  }
  process.send({ id: msg.id, record });
});
process.on('disconnect', () => process.exit(0));
