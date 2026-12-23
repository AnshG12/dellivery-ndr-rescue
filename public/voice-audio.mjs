export async function recordVoice() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Microphone recording is unavailable.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  let recorder;
  try {
    recorder = new MediaRecorder(stream);
    const chunks = [];
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
    const audio = new Promise((resolve, reject) => {
      const timeout = setTimeout(stop, 5400);
      const cleanup = () => {
        clearTimeout(timeout);
        for (const track of stream.getTracks()) track.stop();
      };
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => {
        cleanup();
        resolve(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.onerror = () => {
        cleanup();
        reject(new Error('Could not record the voice reply.'));
      };
      try { recorder.start(); } catch (error) { cleanup(); reject(error); }
    });
    return { audio, stop };
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
}

export async function pcmVoice(blob) {
  if (blob.size > 2_000_000) throw new Error('Choose a voice clip under six seconds.');
  const context = new AudioContext({ sampleRate: 16_000 });
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    if (decoded.length > 96_000) throw new Error('Choose a voice clip under six seconds.');
    const source = decoded.getChannelData(0);
    const audio = new DataView(new ArrayBuffer(source.length * 2));
    for (let i = 0; i < source.length; i++) audio.setInt16(i * 2, Math.max(-1, Math.min(1, source[i])) * 32767, true);
    return audio.buffer;
  } finally {
    await context.close();
  }
}
