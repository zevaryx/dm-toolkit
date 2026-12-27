/** A stand-in for the browser's audio with a clock of its own. It can say how loud each file is now. */
import assert from 'node:assert/strict';
import { FileRefused } from '../../src/web/common/audio-engine.ts';
import type { AudioEnv } from '../../src/web/common/audio-engine.ts';

type Event = { type: 'set' | 'ramp'; value: number; at: number };

class FakeParam {
  value = 0;
  events: Event[] = [];
  setValueAtTime(value: number, at: number): void { this.add({ type: 'set', value, at }); }
  linearRampToValueAtTime(value: number, at: number): void { this.add({ type: 'ramp', value, at }); }
  cancelScheduledValues(from: number): void { this.events = this.events.filter((e) => e.at < from); }
  /** As the Web Audio specification has it: a ramp starts at the event before it. */
  valueAt(t: number): number {
    let before: Event = { type: 'set', value: this.value, at: 0 };
    for (const e of this.events) {
      if (e.at <= t) before = e;
      else if (e.type === 'ramp') return before.value + ((e.value - before.value) * (t - before.at)) / (e.at - before.at);
      else break;
    }
    return before.value;
  }
  private add(e: Event): void {
    this.events.push(e);
    this.events.sort((a, b) => a.at - b.at);
  }
}

class FakeNode {
  to: FakeNode | null = null;
  gain = new FakeParam();
  threshold = new FakeParam(); knee = new FakeParam(); ratio = new FakeParam();
  attack = new FakeParam(); release = new FakeParam();
  connect(node: FakeNode): FakeNode { return (this.to = node); }
  disconnect(): void { this.to = null; }
}

export class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null;
  loop = false; loopStart = 0; loopEnd = 0;
  startedAt: number | null = null; offset = 0; stopAt = Infinity;
  onended: (() => void) | null = null;
  readonly context: FakeContext;
  constructor(context: FakeContext) {
    super();
    this.context = context;
  }
  start(_when: number, offset: number): void {
    this.startedAt = this.context.currentTime;
    this.offset = offset;
  }
  stop(at: number): void { this.stopAt = at; }
}

export class FakeElement {
  src = ''; loop = false; currentTime = 0; paused = true; ended = false;
  onended: (() => void) | null = null;
  ontimeupdate: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onloadedmetadata: (() => void) | null = null;
  readonly refuse: () => string | null;
  constructor(refuse: () => string | null) {
    this.refuse = refuse;
  }
  play(): Promise<void> {
    const name = this.refuse();
    if (name) return Promise.reject(Object.assign(new Error(name), { name }));
    this.paused = false;
    this.ended = false;
    this.onloadedmetadata?.();
    return Promise.resolve();
  }
  pause(): void { this.paused = true; }
}

interface FakeBuffer {
  url: string; length: number; numberOfChannels: number; sampleRate: number; duration: number;
  getChannelData(): Float32Array;
}

export class FakeContext {
  currentTime = 0;
  state = 'suspended';
  allowed = true;
  destination = new FakeNode();
  sources: FakeSource[] = [];
  elementNodes: { element: FakeElement; node: FakeNode }[] = [];
  listeners: (() => void)[] = [];
  bufferOf: (bytes: ArrayBuffer) => FakeBuffer;
  constructor(bufferOf: (bytes: ArrayBuffer) => FakeBuffer) { this.bufferOf = bufferOf; }
  addEventListener(_type: string, run: () => void): void { this.listeners.push(run); }
  resume(): Promise<void> {
    if (!this.allowed) return new Promise(() => undefined);
    this.setState('running');
    return Promise.resolve();
  }
  setState(state: string): void {
    this.state = state;
    for (const run of this.listeners) run();
  }
  createGain(): FakeNode {
    const node = new FakeNode();
    node.gain.value = 1;
    return node;
  }
  createDynamicsCompressor(): FakeNode { return new FakeNode(); }
  createBufferSource(): FakeSource {
    const source = new FakeSource(this);
    this.sources.push(source);
    return source;
  }
  createMediaElementSource(element: FakeElement): FakeNode {
    const node = new FakeNode();
    this.elementNodes.push({ element, node });
    return node;
  }
  decodeAudioData(bytes: ArrayBuffer): Promise<FakeBuffer> {
    return new Promise((resolve) => resolve(this.bufferOf(bytes)));
  }
}

interface Request { url: string; aborted: boolean; answer(): Promise<void>; refuse(error: Error): Promise<void> }

/** Lets every promise that can go on do so. */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export function fakeAudio() {
  let time = 100_000;
  let timers: { at: number; run: () => void }[] = [];
  let made = 0;
  const contexts: FakeContext[] = [];
  const elements: FakeElement[] = [];
  const requests: Request[] = [];
  const urls = new Map<string, string>();
  const names = new WeakMap<ArrayBuffer, string>();
  /** Stereo samples a second of the decoded files, so that the memory limit can be reached. */
  const o = { answerAtOnce: true, refusePlay: null as string | null, undecodable: new Set<string>(), bufferLength: 1000 };

  const env = {
    context() {
      const context = new FakeContext((bytes) => {
        const url = names.get(bytes) ?? '';
        if (o.undecodable.has(url)) throw new Error('Unable to decode audio data');
        const samples = new Float32Array(1000).fill(0.5);
        return {
          url, length: o.bufferLength, numberOfChannels: 2, sampleRate: 1000, duration: 1,
          getChannelData: () => samples,
        };
      });
      contexts.push(context);
      return context;
    },
    element() {
      const element = new FakeElement(() => o.refusePlay);
      elements.push(element);
      return element;
    },
    fetch(url: string, signal: AbortSignal) {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const request: Request = {
          url, aborted: false,
          answer() {
            const bytes = new ArrayBuffer(8);
            names.set(bytes, url);
            resolve(bytes);
            return settle();
          },
          refuse(error) {
            reject(error);
            return settle();
          },
        };
        requests.push(request);
        signal.addEventListener('abort', () => {
          request.aborted = true;
          reject(new Error('aborted'));
        });
        if (o.answerAtOnce) void request.answer();
      });
    },
    objectUrl(bytes: ArrayBuffer) {
      const url = `blob:${made++}`;
      urls.set(url, names.get(bytes) ?? 'silence');
      return url;
    },
    freeUrl: (url: string) => void urls.delete(url),
    after(ms: number, run: () => void) {
      const timer = { at: time + ms, run };
      timers.push(timer);
      return () => { timers = timers.filter((t) => t !== timer); };
    },
    now: () => time,
  };

  const context = (): FakeContext => {
    const [only] = contexts;
    assert.ok(only, 'no context');
    return only;
  };

  function move(ms: number): void {
    time += ms;
    for (const c of contexts) {
      if (c.state !== 'running') continue;
      c.currentTime += ms / 1000;
      for (const s of c.sources) {
        const length = s.loop || !s.buffer ? Infinity : s.buffer.duration;
        const isOver = s.startedAt !== null && c.currentTime >= Math.min(s.stopAt, s.startedAt + length);
        if (!isOver) continue;
        s.startedAt = null;
        s.onended?.();
      }
    }
  }

  function loudness(first: FakeNode): number {
    let level = 1;
    let node: FakeNode | null = first.to;
    for (; node && node !== context().destination; node = node.to) {
      if (node.gain.events.length > 0) level *= node.gain.valueAt(context().currentTime);
    }
    return node ? level : 0;
  }

  /** Every place where this file is sounding now, with its loudness before the limiter. */
  function heard(url: string): number[] {
    const sources = context().sources.filter((s) => s.startedAt !== null && s.buffer?.url === url);
    const playing = context().elementNodes.filter(({ element }) => !element.paused && urls.get(element.src) === url);
    return [...sources, ...playing.map(({ node }) => node)].map((n) => Math.round(loudness(n) * 1e4) / 1e4);
  }

  return {
    // The engine uses only what the fakes have.
    env: env as unknown as AudioEnv,
    o, requests, elements, urls, heard, context, contexts,
    timers: () => timers.length,
    /** Moves the clocks, and runs due timers in order. */
    async tick(ms: number): Promise<void> {
      const end = time + ms;
      for (;;) {
        const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((t) => t !== next);
        move(next.at - time);
        next.run();
        await settle();
      }
      move(end - time);
      await settle();
    },
    /** Moves the clocks while the page is too busy for its timers. */
    hang: (ms: number) => move(ms),
    /** The elements playing a file. */
    playing: (url: string) => elements.filter((e) => !e.paused && urls.get(e.src) === url),
    refused: (status: number) => new FileRefused(status),
  };
}
