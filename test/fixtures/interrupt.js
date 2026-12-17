import { runReport } from '../../src/report.js';
import { localModel } from '../../src/team.js';

// Exit mid-call: no exceptions or finally blocks get to clean up the lock.
const model = {
  ...localModel,
  generate(request) {
    if (request.agent.id === 'writer') process.exit(73);
    return localModel.generate(request);
  },
};
await runReport({ root: process.cwd(), day: process.argv[2], model });
