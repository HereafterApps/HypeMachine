// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import { InlineDriver } from '../src/jobs/driver.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await wait(5);
  }
}

describe('InlineDriver', () => {
  it('holds jobs until started, then runs them in order', async () => {
    const driver = new InlineDriver();
    const seen: number[] = [];
    driver.process('generate', async (data: { n: number }) => {
      seen.push(data.n);
    });
    await driver.enqueue('generate', { n: 1 });
    await driver.enqueue('generate', { n: 2 });
    expect(seen).toEqual([]);
    expect((await driver.counts()).generate.waiting).toBe(2);

    await driver.start();
    await until(() => seen.length === 2);
    expect(seen).toEqual([1, 2]);
    await driver.stop();
  });

  it('respects per-queue concurrency', async () => {
    const driver = new InlineDriver();
    let running = 0;
    let peak = 0;
    let done = 0;
    driver.process(
      'publish',
      async () => {
        running++;
        peak = Math.max(peak, running);
        await wait(20);
        running--;
        done++;
      },
      2,
    );
    await driver.start();
    for (let i = 0; i < 6; i++) await driver.enqueue('publish', {});
    await until(() => done === 6);
    expect(peak).toBe(2);
    await driver.stop();
  });

  it('retries a failing job with backoff, then records the failure', async () => {
    const driver = new InlineDriver({ attempts: 3, backoffBaseMs: 5 });
    let attempts = 0;
    driver.process('video', async () => {
      attempts++;
      throw new Error('boom');
    });
    await driver.start();
    await driver.enqueue('video', {});
    await until(() => attempts === 3);
    await wait(30);
    expect(attempts).toBe(3);
    expect((await driver.counts()).video.failed).toBe(1);
    await driver.stop();
  });

  it('succeeds on a later attempt without counting a failure', async () => {
    const driver = new InlineDriver({ attempts: 3, backoffBaseMs: 5 });
    let attempts = 0;
    let finished = false;
    driver.process('publish', async () => {
      attempts++;
      if (attempts < 2) throw new Error('transient');
      finished = true;
    });
    await driver.start();
    await driver.enqueue('publish', {});
    await until(() => finished);
    expect(attempts).toBe(2);
    expect((await driver.counts()).publish.failed).toBe(0);
    await driver.stop();
  });

  it('de-duplicates jobs that share a jobId', async () => {
    const driver = new InlineDriver();
    let runs = 0;
    driver.process('publish', async () => {
      runs++;
    });
    await driver.start();
    await driver.enqueue('publish', {}, { jobId: 'publish-abc' });
    await driver.enqueue('publish', {}, { jobId: 'publish-abc' });
    await driver.enqueue('publish', {}, { jobId: 'publish-def' });
    await until(() => runs === 2);
    await wait(20);
    expect(runs).toBe(2);
    await driver.stop();
  });

  it('runs repeating jobs immediately and then on the interval', async () => {
    const driver = new InlineDriver();
    let ticks = 0;
    driver.process('scheduler', async () => {
      ticks++;
    });
    await driver.repeat('scheduler', 'tick', 25);
    await driver.start();
    await until(() => ticks >= 3);
    await driver.stop();
    const stoppedAt = ticks;
    await wait(60);
    expect(ticks).toBe(stoppedAt); // no ticks after stop
  });

  it('honors delays and drops everything on reset', async () => {
    const driver = new InlineDriver();
    let runs = 0;
    driver.process('generate', async () => {
      runs++;
    });
    await driver.enqueue('generate', {});
    await driver.reset();
    await driver.start();
    await wait(20);
    expect(runs).toBe(0);

    const startedAt = Date.now();
    await driver.enqueue('generate', {}, { delayMs: 40 });
    await until(() => runs === 1);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(35);
    await driver.stop();
  });

  it('waits for in-flight jobs on stop', async () => {
    const driver = new InlineDriver();
    let finished = false;
    driver.process('publish', async () => {
      await wait(40);
      finished = true;
    });
    await driver.start();
    await driver.enqueue('publish', {});
    await wait(5);
    await driver.stop();
    expect(finished).toBe(true);
  });
});
