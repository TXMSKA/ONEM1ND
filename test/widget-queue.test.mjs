import assert from 'node:assert/strict';
import test from 'node:test';
import { createLine } from '../gui/app/widget-queue.mjs';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('an idle line starts in the same stack and queued operations run in arrival order', async () => {
  const line = createLine();
  const gate = deferred();
  const order = [];

  const first = line.push('start', async () => {
    order.push('start');
    await gate.promise;
    order.push('start done');
  });
  assert.deepEqual(order, ['start']);
  const second = line.push('restore', () => order.push('restore'));
  const third = line.push('access', () => order.push('access'));
  assert.equal(line.has('start'), true);
  assert.equal(line.has('restore'), true);
  assert.deepEqual(order, ['start']);

  gate.resolve();
  await Promise.all([first, second, third]);
  assert.deepEqual(order, ['start', 'start done', 'restore', 'access']);
  assert.equal(line.has('start'), false);
  assert.equal(line.has('restore'), false);
  line.push('restore', () => order.push('again'));
  line.push('access', () => order.push('immediately'));
  assert.deepEqual(order.slice(-2), ['again', 'immediately']);
});

for (const kind of ['version', 'access']) {
  test(`a newer ${kind} replaces a queued one and takes its own place in line`, async () => {
    const line = createLine();
    const gate = deferred();
    const order = [];
    const running = line.push(kind, () => gate.promise);
    const replaced = line.push(kind, () => order.push('replaced'));
    const other = line.push('restore', () => order.push('restore'));
    const newer = line.push(kind, () => order.push('newer'));

    await replaced;
    assert.deepEqual(order, []);
    assert.equal(line.has(kind), true);

    gate.resolve();
    await Promise.all([running, other, newer]);
    assert.deepEqual(order, ['restore', 'newer']);
  });
}

for (const [first, second] of [['detach', 'attach'], ['attach', 'detach']]) {
  test(`a ${first} after a queued ${second} joins the line, and repeated moves share a turn`, async () => {
    const line = createLine();
    const gate = deferred();
    const order = [];
    const running = line.push(first, async () => {
      order.push(first);
      await gate.promise;
    });
    assert.equal(line.push(first, () => order.push('duplicate running')), running);

    const opposite = line.push(second, () => order.push(second));
    const other = line.push('restore', () => order.push('restore'));
    assert.equal(line.push(second, () => order.push('duplicate queued')), opposite);
    const last = line.push(first, () => order.push(first));
    assert.equal(line.push(first, () => order.push('duplicate last')), last);
    assert.equal(line.has(first), true);
    assert.equal(line.has(second), true);
    assert.deepEqual(order, [first]);

    gate.resolve();
    await Promise.all([running, opposite, other, last]);
    assert.deepEqual(order, [first, second, 'restore', first]);
  });
}

for (const kind of ['version', 'detach', 'attach', 'start']) {
  test(`a ${kind} overtakes a frame address wait and queued work keeps its order`, async () => {
    const line = createLine();
    const address = deferred();
    const resumed = deferred();
    const order = [];
    let current;
    const running = line.push('start', async op => {
      current = op;
      const answer = await op.wait(address.promise);
      resumed.resolve({ live: op.live, answer });
    });
    const access = line.push('access', () => order.push('access'));
    assert.equal(current.live, true);
    assert.deepEqual(order, []);

    const next = line.push(kind, () => order.push(kind));
    assert.equal(current.live, false);
    await Promise.all([running, access, next]);
    assert.deepEqual(order, ['access', kind]);
    assert.deepEqual(await resumed.promise, { live: false, answer: undefined });

    address.reject(new Error('Late address failure'));
  });
}

test('even an overtaker waits for an ordinary await', async () => {
  const line = createLine();
  const desktop = deferred();
  const order = [];
  const running = line.push('start', async op => {
    await desktop.promise;
    order.push(op.live);
  });
  const others = ['version', 'detach', 'attach', 'start'].map(kind => line.push(kind, () => order.push(kind)));
  assert.deepEqual(order, []);
  desktop.resolve();

  await Promise.all([running, ...others]);
  assert.deepEqual(order, [true, 'version', 'detach', 'attach', 'start']);
});

test('access and restore wait for a live frame address', async () => {
  const line = createLine();
  const address = deferred();
  const order = [];
  const running = line.push('start', async op => {
    const answer = await op.wait(address.promise);
    order.push([op.live, answer]);
  });
  const access = line.push('access', () => order.push('access'));
  const restore = line.push('restore', () => order.push('restore'));
  assert.deepEqual(order, []);
  address.resolve('frame');

  await Promise.all([running, access, restore]);
  assert.deepEqual(order, [[true, 'frame'], 'access', 'restore']);
});

test('an operation can enter and leave an overtaking wait before its next ordinary wait', async () => {
  const line = createLine();
  const address = deferred();
  const desktop = deferred();
  const desktopStarted = deferred();
  const order = [];
  const running = line.push('start', async op => {
    order.push(await op.wait(address.promise));
    desktopStarted.resolve();
    await desktop.promise;
    order.push(op.live);
  });
  address.resolve('frame');
  await desktopStarted.promise;

  const version = line.push('version', () => order.push('version'));
  assert.deepEqual(order, ['frame']);
  desktop.resolve();
  await Promise.all([running, version]);
  assert.deepEqual(order, ['frame', true, 'version']);
});

test('a running detach keeps its turn even during op.wait', async () => {
  const line = createLine();
  const address = deferred();
  const order = [];
  const running = line.push('detach', async op => {
    const answer = await op.wait(address.promise);
    order.push([op.live, answer]);
  });
  const others = ['version', 'attach', 'detach', 'start'].map(kind => line.push(kind, () => order.push(kind)));
  assert.deepEqual(order, []);
  address.resolve('frame');

  await Promise.all([running, ...others]);
  assert.deepEqual(order, [[true, 'frame'], 'version', 'attach', 'detach', 'start']);
});

test('end empties the line, settles callers and makes a late answer dead', async () => {
  const line = createLine();
  const address = deferred();
  const resumed = deferred();
  const order = [];
  let current;
  const running = line.push('start', async op => {
    current = op;
    const answer = await op.wait(address.promise);
    order.push(answer);
    resumed.resolve(op.live);
  });
  const pending = line.push('access', () => order.push('queued'));

  line.end();
  line.end();
  assert.equal(current.live, false);
  assert.equal(line.has('start'), false);
  assert.equal(line.has('access'), false);
  await Promise.all([running, pending, line.push('start', () => order.push('after end'))]);
  assert.deepEqual(order, []);

  address.resolve('late');
  assert.equal(await resumed.promise, false);
  assert.deepEqual(order, ['late']);
});

test('a synchronous throw and a rejected wait both settle and leave the line running', async () => {
  const line = createLine();
  const address = deferred();
  const order = [];
  const first = line.push('start', () => {
    throw new Error('Start failed');
  });
  const second = line.push('access', async op => {
    try {
      await op.wait(address.promise);
    } catch (error) {
      order.push(error.message);
      throw error;
    }
  });
  const third = line.push('restore', () => order.push('restore'));
  address.reject(new Error('Address failed'));

  await Promise.all([first, second, third]);
  assert.deepEqual(order, ['Address failed', 'restore']);
});
