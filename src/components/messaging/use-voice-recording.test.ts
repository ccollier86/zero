/** Exercise capture lifetimes and encoder output with synthetic browser events and no device access. */
import { expect, test } from 'bun:test';
import { VOICE_MAX_SECONDS, VoiceRecordingSession } from './use-voice-recording';

/** Keep clocks, permission grants and media events local to this attempt. */
function capture(maxBytes = 1000) {
  let now = 0, tick: (() => void) | undefined;
  const deadlines = new Map<number, () => void>();
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop: () => { track.readyState = 'ended'; } });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const permission = Promise.withResolvers<typeof stream>();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const context = Object.assign(new EventTarget(), {
    state: 'running', resume: async () => {}, close: async () => { context.state = 'closed'; },
    createAnalyser: () => ({ fftSize: 16, getFloatTimeDomainData: (input: Float32Array) => input.fill(0.1) }),
    createMediaStreamSource: () => ({ connect: () => {} }),
  });
  const recorder = Object.assign(new EventTarget(), {
    state: 'inactive', mimeType: 'audio/webm;codecs=opus',
    start: () => { recorder.state = 'recording'; }, stop: () => { recorder.state = 'inactive'; },
  });
  const browser = Object.assign(new EventTarget(), {
    document, performance: { now: () => now },
    setTimeout: (fn: () => void, ms: number) => { deadlines.set(ms, fn); return ms; },
    clearTimeout: (ms: number) => deadlines.delete(ms),
    setInterval: (fn: () => void) => { tick = fn; return 1; }, clearInterval: () => { tick = undefined; },
    navigator: { mediaDevices: { getUserMedia: () => permission.promise } },
    AudioContext: function () { return context; }, MediaRecorder: function () { return recorder; },
  });
  const files: File[] = [], states: { phase: string; elapsed: number; error: string | null; levels: readonly number[] }[] = [];
  const session = new VoiceRecordingSession(maxBytes, (state, file) => {
    states.push(state);
    if (file) files.push(file);
  }, browser as unknown as typeof window);
  const request = session.start('audio/webm;codecs=opus');
  return {
    session, files, track, recorder, document, context, permission, request, deadlines,
    latest: () => states.at(-1)!,
    allow: () => { permission.resolve(stream); return request; },
    sample: () => { now += 100; tick?.(); },
    chunk: (bytes: string, type = recorder.mimeType) => recorder.dispatchEvent(
      Object.assign(new Event('dataavailable'), { data: new Blob([bytes], { type }) })),
    finish: () => recorder.dispatchEvent(new Event('stop')),
  };
}

test('duration limit finishes a measured draft once, including encoder bytes flushed after Stop', async () => {
  const note = capture(4);
  await note.allow();
  for (let i = 0; i < 50; i++) note.sample();
  expect(note.latest()).toMatchObject({ phase: 'recording', elapsed: 5 });
  expect(note.latest().levels).toHaveLength(40);
  expect(note.latest().levels[0]).toBeCloseTo(2 / 3);
  note.chunk('ab');
  note.deadlines.get(VOICE_MAX_SECONDS * 1000)!();
  expect(note.latest().phase).toBe('stopping');
  expect(note.track.readyState).toBe('ended');
  expect(note.context.state).toBe('closed');
  expect(note.files).toHaveLength(0);
  note.chunk('cd'); note.finish(); note.finish();
  expect(note.files).toHaveLength(1);
  expect(note.files[0]?.type).toBe('audio/webm');
  expect(await note.files[0]?.text()).toBe('abcd');
  expect(note.deadlines.size).toBe(0);
});

test('a late permission grant closes its stream after disposal and cannot revive capture', async () => {
  const note = capture();
  note.session.dispose();
  await note.allow();
  expect(note.context.state).toBe('closed');
  expect(note.track.readyState).toBe('ended');
  expect(note.recorder.state).toBe('inactive');
  expect(note.files).toHaveLength(0);
});

test('permission failure is actionable and never exposes the underlying device message', async () => {
  const note = capture();
  note.permission.reject(new DOMException('Synthetic device details', 'NotAllowedError'));
  await note.request;
  expect(note.latest().error).toContain('Microphone access was blocked');
  expect(note.latest().error).not.toContain('Synthetic');
  expect(note.context.state).toBe('closed');
});

test.each([['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', '.m4a'], ['audio/ogg;codecs=opus', 'audio/ogg', '.ogg']])(
  'uses reported %s bytes when the recorder omits its MIME type', async (type, base, extension) => {
    const note = capture();
    await note.allow();
    note.recorder.mimeType = '';
    note.session.stop();
    note.chunk('ab', type);
    note.finish();
    expect(note.files[0]?.type).toBe(base);
    expect(note.files[0]?.name.endsWith(extension)).toBe(true);
  },
);

test('discard during encoder flush prevents late bytes from entering local review', async () => {
  const note = capture();
  await note.allow();
  note.chunk('ab');
  note.session.stop();
  note.session.dispose();
  note.chunk('cd'); note.finish();
  expect(note.files).toHaveLength(0);
  expect(note.deadlines.size).toBe(0);
});

test.each(['hidden', 'ended', 'unexpected stop', 'overflow', 'missing type', 'unsupported type', 'mismatch', 'timeout', 'empty'])(
  'discards bytes and rejects late completion after %s', async reason => {
    const note = capture(3);
    await note.allow();
    if (reason === 'missing type') note.recorder.mimeType = '';
    if (reason !== 'empty') note.chunk('ab');
    if (reason === 'ended') note.track.dispatchEvent(new Event('ended'));
    else if (reason === 'unexpected stop') note.finish();
    else {
      note.session.stop();
      if (reason === 'hidden') { note.document.hidden = true; note.document.dispatchEvent(new Event('visibilitychange')); }
      if (reason === 'overflow') note.chunk('cd');
      if (reason === 'unsupported type') note.chunk('c', 'video/webm');
      if (reason === 'mismatch') note.chunk('c', 'audio/mp4');
      if (reason === 'timeout') note.deadlines.get(5000)!();
    }
    note.finish();
    expect(note.files).toHaveLength(0);
    expect(note.latest().phase).toBe('idle');
    expect(note.latest().error).toBeTruthy();
    expect(note.track.readyState).toBe('ended');
    expect(note.context.state).toBe('closed');
    expect(note.deadlines.size).toBe(0);
  },
);
