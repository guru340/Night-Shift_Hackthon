import express from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  settingsSchema,
  settings as loadSettings
} from '../../packages/shared/config.ts';

import {
  currentShift,
  resumeShift,
  startShift
} from '../../packages/workflows/shift.ts';

import {
  writeReports,
  snapshot
} from '../../packages/agents/report.ts';

import {
  Store,
  message
} from '../../packages/persistence/store.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const store = new Store(root);
const app = express();

app.disable('x-powered-by');

const listeners = new Set<(value: unknown) => void>();

app.use(express.json({ limit: '32kb' }));

// Get the current application state
function view() {
  const settings = loadSettings(store);

  return snapshot(store, settings, currentShift(store));
}

// Broadcast state changes to connected clients
function broadcast() {
  const body = JSON.stringify(view());

  for (const listener of listeners) {
    listener(body);
  }
}

// Common response and error handling
function result<T>(
  work: () => T,
  response: express.Response
) {
  try {
    response.json(work());
  } catch (error) {
    response.status(400).json({
      error: message(error)
    });
  }
}

// Return only predefined, trusted report filenames
function getReportFileName(format: string): string | null {
  switch (format) {
    case 'markdown':
    case 'md':
      return 'morning.md';

    case 'json':
      return 'morning.json';

    case 'html':
      return 'morning.html';

    default:
      return null;
  }
}

// Get application state
app.get('/api/state', (_request, response) => {
  result(view, response);
});

// Server-Sent Events (SSE)
app.get('/api/events', (request, response) => {
  request.setTimeout(0);

  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  });

  const send = (value: unknown) => {
    const data =
      typeof value === 'string'
        ? value
        : JSON.stringify(value);

    response.write(`data: ${data}\n\n`);
  };

  const listener = (value: unknown) => {
    send(value);
  };

  listeners.add(listener);

  send(view());

  request.on('close', () => {
    listeners.delete(listener);
  });
});

// Update application settings
app.put('/api/settings', (request, response) => {
  result(() => {
    const value = settingsSchema.parse(request.body);

    store.put('control', 'settings', value);

    broadcast();

    return value;
  }, response);
});

// Start shift
app.post('/api/shift/start', (_request, response) => {
  result(() => {
    const run = startShift(store);

    broadcast();

    return run;
  }, response);
});

// Resume shift
app.post('/api/shift/resume', (_request, response) => {
  result(() => {
    const run = resumeShift(store);

    broadcast();

    return run;
  }, response);
});

// Stop shift
app.post('/api/shift/stop', (_request, response) => {
  result(() => {
    const run = currentShift(store);

    if (!run) {
      throw new Error('No active shift.');
    }

    const stopped = {
      ...run,
      status: 'stopping',
      stop: true,
      ended: new Date().toISOString()
    };

    store.put('shifts', run.id, stopped);

    broadcast();

    return stopped;
  }, response);
});

// Download report
app.get('/api/report/:format', async (request, response) => {
  try {
    const run = currentShift(store);

    if (!run) {
      response.status(404).json({
        error: 'No report is available.'
      });
      return;
    }

    // Validate report format against predefined filenames
    const fileName = getReportFileName(request.params.format);

    if (!fileName) {
      response.status(400).json({
        error: 'Invalid report format.'
      });
      return;
    }

    
    if (
      typeof run.id !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(run.id)
    ) {
      response.status(500).json({
        error: 'Invalid shift identifier.'
      });
      return;
    }

    
    const report = join(
      root,
      'reports',
      run.id,
      fileName
    );

    // Generate reports if missing
    if (!existsSync(report)) {
      await writeReports(store, view());
    }

    
    response.download(report, (error) => {
      if (error && !response.headersSent) {
        response.status(404).json({
          error: 'Report file is unavailable.'
        });
      } else if (error) {
        response.destroy();
      }
    });

  } catch (error) {
    console.error('Report generation failed:', error);

    if (!response.headersSent) {
      response.status(500).json({
        error: 'Unable to generate report.'
      });
    }
  }
});


app.get('/health', (_request, response) => {
  response.json({
    ok: true,
    service: 'flakeguard-server',
    time: new Date().toISOString()
  });
});


const port = Number(process.env.PORT || 4317);


if (import.meta.main) {
  app.listen(port, () => {
    console.log(
      JSON.stringify({
        service: 'flakeguard-server',
        port
      })
    );
  });
}

export { app };