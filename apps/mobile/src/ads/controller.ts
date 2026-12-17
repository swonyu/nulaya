/** The ad lifecycle is deliberately independent of shopping state and React/native SDKs. */
export type ConsentInfo = Readonly<{
  canRequestAds: boolean;
  privacyOptionsRequired: boolean;
}>;

export interface AdsAdapter {
  updateConsent(): Promise<ConsentInfo>;
  showFormIfRequired(): Promise<ConsentInfo>;
  showPrivacyOptions(): Promise<ConsentInfo>;
  initialize(): Promise<void>;
}

export type AdPhase =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'privacy'
  | 'initializing'
  | 'paused'
  | 'ready'
  | 'blocked'
  | 'unavailable';

export type AdsSnapshot = Readonly<{
  phase: AdPhase;
  foreground: boolean;
  privacyOptionsRequired: boolean;
  canRequestAds: boolean;
  canRenderBanner: boolean;
  revision: number;
}>;

function deadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ads-operation-timeout')), timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Consent update and native initialization have deadlines. User-facing consent forms do not:
 * a shopper may take as long as she needs. No timeout or error grants consent.
 * A generation invalidates every late callback after teardown or a newer privacy decision.
 */
export class AdsController {
  private snapshot: AdsSnapshot;
  private listeners = new Set<() => void>();
  private mounted = false;
  private generation = 0;
  private running: Promise<void> | null = null;
  private consentFlight: Promise<ConsentInfo> | null = null;
  private updateFlight: Promise<ConsentInfo> | null = null;
  private privacyFlight: Promise<ConsentInfo> | null = null;
  private initialization: Promise<void> | null = null;
  private initialized = false;
  private foregroundWaiters = new Set<() => void>();
  private readonly networkTimeoutMs: number;
  private readonly initializationTimeoutMs: number;
  private readonly adapter: AdsAdapter;
  private readonly enabled: boolean;

  constructor(
    adapter: AdsAdapter,
    enabled: boolean,
    options: {
      foreground?: boolean;
      networkTimeoutMs?: number;
      initializationTimeoutMs?: number;
    } = {},
  ) {
    this.adapter = adapter;
    this.enabled = enabled;
    this.networkTimeoutMs = options.networkTimeoutMs ?? 20_000;
    this.initializationTimeoutMs = options.initializationTimeoutMs ?? 45_000;
    this.snapshot = {
      phase: enabled ? 'idle' : 'disabled',
      foreground: options.foreground ?? true,
      privacyOptionsRequired: false,
      canRequestAds: false,
      canRenderBanner: false,
      revision: 0,
    };
  }

  getSnapshot = (): AdsSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(change: Partial<AdsSnapshot>) {
    const next = { ...this.snapshot, ...change };
    next.canRenderBanner =
      this.mounted &&
      this.enabled &&
      next.foreground &&
      next.phase === 'ready' &&
      next.canRequestAds;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  private current(generation: number) {
    return this.mounted && this.enabled && generation === this.generation;
  }

  private async foreground() {
    while (!this.snapshot.foreground && this.mounted) {
      await new Promise<void>((resolve) => this.foregroundWaiters.add(resolve));
    }
    if (!this.mounted || !this.snapshot.foreground) throw new Error('ads-owner-not-active');
  }

  /** Single shared flight also prevents duplicate native forms during React effect remounts. */
  private gather(): Promise<ConsentInfo> {
    if (!this.consentFlight) {
      const flight = (async () => {
        if (this.privacyFlight) await this.privacyFlight;
        do {
          await this.foreground();
        } while (this.mounted && !this.snapshot.foreground);
        if (!this.mounted) throw new Error('ads-owner-unmounted');
        if (!this.updateFlight) {
          const update = this.adapter.updateConsent();
          this.updateFlight = update;
          void update.then(
            () => {
              if (this.updateFlight === update) this.updateFlight = null;
            },
            () => {
              if (this.updateFlight === update) this.updateFlight = null;
            },
          );
        }
        const updated = await deadline(this.updateFlight, this.networkTimeoutMs);
        if (!this.mounted) throw new Error('ads-owner-unmounted');
        if (typeof updated?.privacyOptionsRequired === 'boolean') {
          this.emit({ privacyOptionsRequired: updated.privacyOptionsRequired });
        }
        do {
          await this.foreground();
        } while (this.mounted && !this.snapshot.foreground);
        if (!this.mounted) throw new Error('ads-owner-unmounted');
        return this.adapter.showFormIfRequired();
      })();
      this.consentFlight = flight;
      void flight.then(
        () => {
          if (this.consentFlight === flight) this.consentFlight = null;
        },
        () => {
          if (this.consentFlight === flight) this.consentFlight = null;
        },
      );
    }
    return this.consentFlight;
  }

  start = (): Promise<void> => {
    if (!this.enabled) return Promise.resolve();
    if (this.mounted) return this.running ?? Promise.resolve();
    this.mounted = true;
    return this.refresh();
  };

  retry = (): Promise<void> => {
    if (!this.mounted || !this.enabled || this.running || this.privacyFlight) {
      return this.running ?? Promise.resolve();
    }
    if (this.snapshot.phase !== 'unavailable') return Promise.resolve();
    return this.refresh();
  };

  private refresh(): Promise<void> {
    const generation = ++this.generation;
    this.emit({ phase: 'checking', canRequestAds: false, revision: this.snapshot.revision + 1 });
    const work = (async () => {
      try {
        const info = await this.gather();
        if (this.current(generation)) await this.acceptConsent(info, generation);
      } catch {
        if (this.current(generation)) this.emit({ phase: 'unavailable', canRequestAds: false });
      }
    })();
    this.running = work;
    void work.then(() => {
      if (this.running === work) this.running = null;
    });
    return work;
  }

  private async acceptConsent(info: ConsentInfo, generation: number) {
    if (!this.current(generation)) return;
    // Treat malformed native results as unavailable, never as implicit permission.
    if (
      typeof info?.canRequestAds !== 'boolean' ||
      typeof info?.privacyOptionsRequired !== 'boolean'
    ) {
      this.emit({ phase: 'unavailable', canRequestAds: false });
      return;
    }
    this.emit({
      canRequestAds: info.canRequestAds,
      privacyOptionsRequired: info.privacyOptionsRequired,
      phase: info.canRequestAds ? 'initializing' : 'blocked',
    });
    if (!info.canRequestAds) return;
    if (!this.snapshot.foreground) {
      this.emit({ phase: 'paused' });
      return;
    }
    await this.initialize(generation);
  }

  private async initialize(generation: number) {
    if (!this.current(generation) || !this.snapshot.canRequestAds) return;
    this.emit({ phase: 'initializing' });
    try {
      if (!this.initialized) {
        // Keep the native flight even after a deadline: a retry must not initialize twice.
        if (!this.initialization) {
          const initialization = this.adapter.initialize();
          this.initialization = initialization;
          void initialization.catch(() => {
            if (this.initialization === initialization) this.initialization = null;
          });
        }
        await deadline(this.initialization, this.initializationTimeoutMs);
        this.initialized = true;
      }
      if (this.current(generation)) this.emit({ phase: 'ready' });
    } catch {
      if (this.current(generation)) this.emit({ phase: 'unavailable', canRequestAds: false });
    }
  }

  showPrivacyOptions = (): Promise<void> => {
    if (
      !this.mounted ||
      !this.enabled ||
      !this.snapshot.privacyOptionsRequired ||
      this.snapshot.phase === 'checking' ||
      this.snapshot.phase === 'privacy'
    ) {
      return this.running ?? Promise.resolve();
    }
    const generation = ++this.generation;
    this.emit({ phase: 'privacy', canRequestAds: false, revision: this.snapshot.revision + 1 });
    const work = (async () => {
      try {
        do {
          await this.foreground();
        } while (this.mounted && !this.snapshot.foreground);
        if (!this.current(generation)) return;
        if (!this.privacyFlight) this.privacyFlight = this.adapter.showPrivacyOptions();
        const flight = this.privacyFlight;
        const info = await flight;
        if (this.privacyFlight === flight) this.privacyFlight = null;
        if (this.current(generation)) await this.acceptConsent(info, generation);
      } catch {
        this.privacyFlight = null;
        if (this.current(generation)) this.emit({ phase: 'unavailable', canRequestAds: false });
      }
    })();
    this.running = work;
    void work.then(() => {
      if (this.running === work) this.running = null;
    });
    return work;
  };

  setForeground = (foreground: boolean) => {
    if (this.snapshot.foreground === foreground) return;
    this.emit({ foreground });
    if (foreground) {
      for (const resolve of this.foregroundWaiters) resolve();
      this.foregroundWaiters.clear();
    }
    if (foreground && this.mounted && this.snapshot.phase === 'paused') {
      const work = this.initialize(this.generation);
      this.running = work;
      void work.then(() => {
        if (this.running === work) this.running = null;
      });
    }
  };

  stop = () => {
    this.mounted = false;
    ++this.generation;
    this.running = null;
    this.emit({ phase: this.enabled ? 'idle' : 'disabled', canRequestAds: false });
    for (const resolve of this.foregroundWaiters) resolve();
    this.foregroundWaiters.clear();
  };
}
