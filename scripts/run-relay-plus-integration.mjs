import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { debuglog } from 'node:util';
import { assertStageOrigin, integrationAccessToken } from '../test/support/integration-stage.mjs';
import { startLocalQuantum } from '../test/support/local-quantum.mjs';

const testFile = 'test/relay-plus-integration.test.mjs';

function runContract(quantum, accessToken, signal) {
  // Debug flags, preloads, and custom test reporters must not inherit the credential.
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'ComSpec', 'PATHEXT']
    .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
  Object.assign(env, { TEMP: quantum.root, TMP: quantum.root, TMPDIR: quantum.root,
    RELAY_PLUS_TEST_URL: quantum.base, RELAY_PLUS_TEST_TOKEN: accessToken });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', testFile], {
      cwd: new URL('../', import.meta.url), env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, signal,
    });
    child.once('error', error => { if (error.name !== 'AbortError') reject(error); });
    child.once('close', (code, killedBy) => resolve(code ?? (128 + constants.signals[killedBy])));
  });
}

async function main(args) {
  if (args.length && !(args.length === 1 && args[0] === '--dry-run')) {
    console.error('Usage: node scripts/run-relay-plus-integration.mjs [--dry-run]');
    return 2;
  }
  try {
    if (process.env.RELAY_PLUS_TEST_URL !== undefined) assertStageOrigin(process.env.RELAY_PLUS_TEST_URL);
  } catch {
    console.error('RELAY_PLUS_TEST_URL must be a loopback origin.');
    return 2;
  }
  if (args.length) {
    console.log([
      'Start disposable pinned Quantum and MySQL using the E2E preparation options.',
      'Check the loopback origin, register one account, grant its plan and create a password envelope.',
      'Sign in through the app with PKCE and its loopback callback.',
      `Run node --test ${testFile} with the stage URL and app token in the child environment.`,
      'Close the stage, check its ports and remove its disposable root.',
    ].join('\n'));
    return 0;
  }
  // Spawn, network and stream diagnostics can expose environments or request data.
  if (['child_process', 'http', 'stream', 'undici'].some(channel => debuglog(channel).enabled)) {
    console.error('Disable Node child_process, HTTP, stream and Undici debug logging before running the stage.');
    return 2;
  }
  const controller = new AbortController();
  const interrupt = signal => controller.abort(128 + constants.signals[signal]);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  let quantum;
  let step = 'starting disposable Quantum';
  let exitCode = 1;
  try {
    quantum = await startLocalQuantum({
      preparedRoot: process.env.ONEM1ND_SIGNIN_E2E_PREPARED_ROOT,
      resumePreparation: process.env.ONEM1ND_SIGNIN_E2E_RESUME_PREPARATION === '1',
    });
    controller.signal.throwIfAborted();
    step = 'provisioning and signing in the disposable account';
    const token = await integrationAccessToken(quantum);
    controller.signal.throwIfAborted();
    step = 'starting the integration test';
    exitCode = await runContract(quantum, token, controller.signal);
  } catch {
    // Setup errors can carry command output, credentials, or a callback URL.
    if (!controller.signal.aborted) console.error(`Integration failed while ${step}.`);
  } finally {
    try {
      // close() calls assertPortReleased for Quantum, MySQL and every tracked callback.
      await quantum?.close();
    } catch {
      console.error('Disposable stage cleanup failed.');
      exitCode ||= 1;
    }
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
  return controller.signal.aborted ? controller.signal.reason : exitCode;
}

process.exitCode = await main(process.argv.slice(2));
