import test from 'node:test';
import assert from 'node:assert/strict';
import { AdsController, type AdsAdapter, type ConsentInfo } from './controller.ts';

const allowed: ConsentInfo = { canRequestAds: true, privacyOptionsRequired: true };
const denied: ConsentInfo = { canRequestAds: false, privacyOptionsRequired: true };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture(overrides: Partial<AdsAdapter> = {}, options = {}) {
  const calls: string[] = [];
  const adapter: AdsAdapter = {
    updateConsent: async () => {
      calls.push('update');
      return overrides.updateConsent ? overrides.updateConsent() : allowed;
    },
    showFormIfRequired: async () => {
      calls.push('form');
      return overrides.showFormIfRequired ? overrides.showFormIfRequired() : allowed;
    },
    showPrivacyOptions: async () => {
      calls.push('privacy');
      return overrides.showPrivacyOptions ? overrides.showPrivacyOptions() : allowed;
    },
    initialize: async () => {
      calls.push('initialize');
      await overrides.initialize?.();
    },
  };
  const controller = new AdsController(adapter, true, options);
  return { controller, calls, adapter };
}

test('disabled mode never calls any consent or advertising method', async () => {
  const { adapter, calls } = fixture();
  const controller = new AdsController(adapter, false);
  await controller.start();
  await controller.retry();
  await controller.showPrivacyOptions();
  controller.setForeground(false);
  controller.setForeground(true);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  assert.deepEqual(calls, []);
});

test('no initialization or banner before current consent and SDK readiness; launch is coalesced', async () => {
  const update = deferred<ConsentInfo>();
  const form = deferred<ConsentInfo>();
  const initialization = deferred<void>();
  const { controller, calls } = fixture({
    updateConsent: () => update.promise,
    showFormIfRequired: () => form.promise,
    initialize: () => initialization.promise,
  });
  const first = controller.start();
  assert.equal(controller.start(), first);
  await tick();
  assert.deepEqual(calls, ['update']);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  update.resolve(allowed);
  await tick();
  assert.deepEqual(calls, ['update', 'form']);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  form.resolve(allowed);
  await tick();
  assert.deepEqual(calls, ['update', 'form', 'initialize']);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  initialization.resolve();
  await first;
  assert.equal(controller.getSnapshot().canRenderBanner, true);
  await controller.start();
  assert.equal(calls.filter((call) => call === 'initialize').length, 1);
});

test('a decision that cannot request ads never initializes and keeps required privacy choices', async () => {
  const { controller, calls } = fixture({ showFormIfRequired: async () => denied });
  await controller.start();
  controller.setForeground(false);
  controller.setForeground(true);
  assert.equal(controller.getSnapshot().phase, 'blocked');
  assert.equal(controller.getSnapshot().privacyOptionsRequired, true);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  assert.deepEqual(calls, ['update', 'form']);
});

test('consent update failure is unavailable, never implicit consent', async () => {
  const { controller, calls } = fixture({
    updateConsent: async () => {
      throw new Error('network');
    },
  });
  await controller.start();
  assert.equal(controller.getSnapshot().phase, 'unavailable');
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  assert.deepEqual(calls, ['update']);
});

test('form failure retains the known privacy entry point and an explicit retry may recover', async () => {
  let fails = true;
  const { controller, calls } = fixture({
    showFormIfRequired: async () => {
      if (fails) throw new Error('form unavailable');
      return allowed;
    },
  });
  await controller.start();
  assert.equal(controller.getSnapshot().phase, 'unavailable');
  assert.equal(controller.getSnapshot().privacyOptionsRequired, true);
  assert.equal(calls.includes('initialize'), false);
  fails = false;
  await controller.retry();
  assert.equal(controller.getSnapshot().canRenderBanner, true);
});

test('definitively rejected native initialization can be retried after refreshing consent', async () => {
  let attempts = 0;
  const { controller, calls } = fixture({
    initialize: async () => {
      if (++attempts === 1) throw new Error('native failure');
    },
  });
  await controller.start();
  assert.equal(controller.getSnapshot().phase, 'unavailable');
  await controller.retry();
  assert.equal(controller.getSnapshot().canRenderBanner, true);
  assert.equal(attempts, 2);
  assert.deepEqual(calls, ['update', 'form', 'initialize', 'update', 'form', 'initialize']);
});

test('teardown before the consent update resolves cannot present a new form or initialize', async () => {
  const update = deferred<ConsentInfo>();
  const { controller, calls } = fixture({ updateConsent: () => update.promise });
  const work = controller.start();
  await tick();
  controller.stop();
  update.resolve(allowed);
  await work;
  assert.deepEqual(calls, ['update']);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
});

test('immediate teardown in the first microtask gap performs zero native calls', async () => {
  const { controller, calls } = fixture();
  const work = controller.start();
  controller.stop();
  await work;
  assert.deepEqual(calls, []);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
});

test('React effect cleanup/remount shares pending native consent work and only the latest owner renders', async () => {
  const update = deferred<ConsentInfo>();
  const { controller, calls } = fixture({ updateConsent: () => update.promise });
  const first = controller.start();
  await tick();
  controller.stop();
  const second = controller.start();
  update.resolve(allowed);
  await Promise.all([first, second]);
  assert.deepEqual(calls, ['update', 'form', 'initialize']);
  assert.equal(controller.getSnapshot().canRenderBanner, true);
});

test('teardown while a native form is open ignores its later permission result', async () => {
  const form = deferred<ConsentInfo>();
  const { controller, calls } = fixture({ showFormIfRequired: () => form.promise });
  const work = controller.start();
  await tick();
  controller.stop();
  form.resolve(allowed);
  await work;
  assert.deepEqual(calls, ['update', 'form']);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
});

test('changed privacy choices supersede an in-flight initialization; late completion cannot revive ads', async () => {
  const initialization = deferred<void>();
  let choice = denied;
  const { controller, calls } = fixture({
    initialize: () => initialization.promise,
    showPrivacyOptions: async () => choice,
  });
  const launch = controller.start();
  await tick();
  assert.equal(controller.getSnapshot().phase, 'initializing');
  await controller.showPrivacyOptions();
  assert.equal(controller.getSnapshot().phase, 'blocked');
  initialization.resolve();
  await launch;
  assert.equal(controller.getSnapshot().phase, 'blocked');
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  choice = allowed;
  await controller.showPrivacyOptions();
  assert.equal(controller.getSnapshot().canRenderBanner, true);
  assert.equal(calls.filter((call) => call === 'initialize').length, 1);
});

test('privacy form failure immediately removes the previous banner permission', async () => {
  const { controller } = fixture({
    showPrivacyOptions: async () => {
      throw new Error('form unavailable');
    },
  });
  await controller.start();
  assert.equal(controller.getSnapshot().canRenderBanner, true);
  const choices = controller.showPrivacyOptions();
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  await choices;
  assert.equal(controller.getSnapshot().phase, 'unavailable');
  assert.equal(controller.getSnapshot().privacyOptionsRequired, true);
});

test('repeated privacy actions share one form, and teardown discards its late result', async () => {
  const privacy = deferred<ConsentInfo>();
  const { controller, calls } = fixture({ showPrivacyOptions: () => privacy.promise });
  await controller.start();
  const first = controller.showPrivacyOptions();
  assert.equal(controller.showPrivacyOptions(), first);
  await tick();
  controller.stop();
  privacy.resolve(allowed);
  await first;
  assert.equal(calls.filter((call) => call === 'privacy').length, 1);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
});

test('no native consent work begins while backgrounded; form waits if app backgrounds during update', async () => {
  const update = deferred<ConsentInfo>();
  const { controller, calls } = fixture(
    { updateConsent: () => update.promise },
    { foreground: false },
  );
  const work = controller.start();
  await tick();
  assert.deepEqual(calls, []);
  controller.setForeground(true);
  await tick();
  assert.deepEqual(calls, ['update']);
  controller.setForeground(false);
  update.resolve(allowed);
  await tick();
  assert.deepEqual(calls, ['update']);
  controller.setForeground(true);
  await work;
  assert.equal(controller.getSnapshot().canRenderBanner, true);
});

test('backgrounding during initialization cannot render an ad; resume does not initialize again', async () => {
  const initialization = deferred<void>();
  const { controller, calls } = fixture({ initialize: () => initialization.promise });
  const work = controller.start();
  await tick();
  controller.setForeground(false);
  initialization.resolve();
  await work;
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  controller.setForeground(true);
  assert.equal(controller.getSnapshot().canRenderBanner, true);
  assert.equal(calls.filter((call) => call === 'initialize').length, 1);
});

test('timed-out consent cannot grant ads when the underlying callback eventually arrives', async () => {
  const update = deferred<ConsentInfo>();
  const { controller, calls } = fixture(
    { updateConsent: () => update.promise },
    { networkTimeoutMs: 5 },
  );
  await controller.start();
  assert.equal(controller.getSnapshot().phase, 'unavailable');
  update.resolve(allowed);
  await tick();
  assert.deepEqual(calls, ['update']);
  assert.equal(controller.getSnapshot().canRenderBanner, false);
});

test('retry while a timed-out native update remains pending reuses that update', async () => {
  const update = deferred<ConsentInfo>();
  const { controller, calls } = fixture(
    { updateConsent: () => update.promise },
    { networkTimeoutMs: 5 },
  );
  await controller.start();
  const retried = controller.retry();
  await tick();
  assert.deepEqual(calls, ['update']);
  update.resolve(allowed);
  await retried;
  assert.equal(controller.getSnapshot().canRenderBanner, true);
});

test('retry cannot duplicate native initialization that is still pending after a deadline', async () => {
  const initialization = deferred<void>();
  const { controller, calls } = fixture(
    { initialize: () => initialization.promise },
    { initializationTimeoutMs: 5 },
  );
  await controller.start();
  assert.equal(controller.getSnapshot().phase, 'unavailable');
  const retried = controller.retry();
  await tick();
  assert.equal(calls.filter((call) => call === 'initialize').length, 1);
  initialization.resolve();
  await retried;
  assert.equal(controller.getSnapshot().canRenderBanner, true);
});

test('malformed native permission data fails closed', async () => {
  const malformed = {
    canRequestAds: 'yes',
    privacyOptionsRequired: true,
  } as unknown as ConsentInfo;
  const { controller, calls } = fixture({ showFormIfRequired: async () => malformed });
  await controller.start();
  assert.equal(controller.getSnapshot().phase, 'unavailable');
  assert.equal(controller.getSnapshot().canRenderBanner, false);
  assert.equal(calls.includes('initialize'), false);
});

test('stopping while waiting for foreground releases the pending lifecycle without native work', async () => {
  const { controller, calls } = fixture({}, { foreground: false });
  const work = controller.start();
  await tick();
  controller.stop();
  await work;
  assert.deepEqual(calls, []);
});

test('effect cleanup/remount while backgrounded continues waiting instead of showing a form', async () => {
  const { controller, calls } = fixture({}, { foreground: false });
  const first = controller.start();
  await tick();
  controller.stop();
  const second = controller.start();
  await tick();
  assert.deepEqual(calls, []);
  controller.setForeground(true);
  await Promise.all([first, second]);
  assert.deepEqual(calls, ['update', 'form', 'initialize']);
});
