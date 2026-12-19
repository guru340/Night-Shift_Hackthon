import { openHarness, workflow, type Stage } from '../../packages/workflows/omega.ts';
import { Store } from '../../packages/persistence/store.ts';
import { setTimeout as sleep } from 'node:timers/promises';

const db = new Store();
const release = db.lock();
const harness = await openHarness(db);
const stages: Stage[] = ['discover','reproduce','investigate','repair','verify','publish','report'];
try {
  await workflow(db, harness, 'recovery', 'single', stages.map(stage => ({ stage, async execute() {
    db.event('recovery', 'single', 'probe', stage, 'entered');
    await db.once('effects', stage, async () => {
      db.event('recovery', 'single', 'probe', stage, 'effect');
      return stage;
    });
    if (stage === 'repair' && process.argv.includes('--interrupt')) {
      process.send?.('kill-now');
      await sleep(90_000);
    }
    return stage;
  } })));
} finally {
  await harness.stop();
  release();
  db.db.close();
}
