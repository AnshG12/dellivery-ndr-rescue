const sampleRate = 16_000;
const maxSamples = sampleRate * 6;

export function encodeVoice(source, sourceRate) {
  const ratio = sourceRate / sampleRate;
  const length = Math.min(maxSamples, Math.floor(source.length / ratio));
  const pcm = new DataView(new ArrayBuffer(length * 2));
  for (let i = 0; i < length; i++) {
    // Average the source samples covered by each output sample to reduce aliasing.
    const start = i * ratio;
    const end = Math.min(source.length, start + ratio);
    let sample = 0;
    for (let j = Math.floor(start); j < end; j++) {
      sample += source[j] * (Math.min(end, j + 1) - Math.max(start, j));
    }
    const signed = Math.round(sample / ratio * 32768);
    pcm.setInt16(i * 2, Math.max(-32768, Math.min(32767, signed)), true);
  }
  return pcm.buffer;
}

function inputError(error) {
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return 'Microphone access is blocked. Allow it in your browser’s site settings or reply in chat.';
  }
  if (error.name === 'NotFoundError') return 'No microphone was found. Connect one or reply in chat.';
  return 'The microphone could not start. Check your input device or reply in chat.';
}

export async function recordVoice({ onLevel, signal, openStream = audio => navigator.mediaDevices.getUserMedia({ audio }) } = {}) {
  if (!globalThis.AudioWorkletNode || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone recording is unavailable in this browser. You can reply in chat.');
  }
  // Create and resume inside the click gesture, before waiting for permission.
  const context = new AudioContext();
  const resumed = context.resume().then(() => true, () => false);
  let stream;
  const close = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context.close().catch(() => {});
  };
  signal?.addEventListener('abort', close, { once: true });
  try {
    stream = await openStream({ channelCount: 1, echoCancellation: true, autoGainControl: true });
    signal?.throwIfAborted();
    if (!await resumed) throw new Error();
    await context.audioWorklet.addModule('/voice-capture.mjs');
    signal?.throwIfAborted();
    const input = context.createMediaStreamSource(stream);
    const capture = new AudioWorkletNode(context, 'voice-capture', { channelCount: 1, channelCountMode: 'explicit' });
    const source = new Float32Array(Math.ceil(context.sampleRate * 6));
    let length = 0;
    let heard = false;
    let finished = false;
    let finish;
    const audio = new Promise(resolve => { finish = resolve; });
    const stop = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', stop);
      input.disconnect();
      capture.disconnect();
      capture.port.onmessage = null;
      capture.port.close();
      close();
      finish({ pcm: encodeVoice(source.subarray(0, length), context.sampleRate), heard });
    };
    const timeout = setTimeout(stop, 6000);
    capture.port.onmessage = ({ data }) => {
      const chunk = data.subarray(0, source.length - length);
      source.set(chunk, length);
      length += chunk.length;
      const rms = Math.sqrt(chunk.reduce((sum, sample) => sum + sample * sample, 0) / chunk.length);
      if (rms >= 0.004) heard = true;
      onLevel?.(Math.min(1, rms * 8));
      if (length === source.length) stop();
    };
    input.connect(capture);
    // The worklet sends PCM to the main thread and leaves its output silent.
    capture.connect(context.destination);
    signal?.removeEventListener('abort', close);
    signal?.addEventListener('abort', stop, { once: true });
    return { audio, stop };
  } catch (error) {
    signal?.removeEventListener('abort', close);
    close();
    if (signal?.aborted) throw signal.reason;
    throw new Error(inputError(error));
  }
}

export async function pcmVoice(blob) {
  if (blob.size > 2_000_000) throw new Error('Choose a voice clip under six seconds.');
  const context = new AudioContext({ sampleRate });
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    if (decoded.duration > 6) throw new Error('Choose a voice clip under six seconds.');
    return encodeVoice(decoded.getChannelData(0), decoded.sampleRate);
  } finally {
    await context.close();
  }
}
