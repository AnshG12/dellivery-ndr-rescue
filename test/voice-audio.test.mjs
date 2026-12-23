import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeVoice } from '../public/voice-audio.mjs';

test('microphone audio encodes to 16 kHz signed little-endian PCM', () => {
  const pcm = Buffer.from(encodeVoice(Float32Array.of(0.5, 0.5, 0.5, -0.5, -0.5, -0.5), 48000));
  assert.deepEqual([...pcm], [255, 63, 1, 192]);
});

test('44.1 kHz microphone audio is resampled and the six-second limit is enforced', () => {
  const pcm = Buffer.from(encodeVoice(new Float32Array(44_100 * 7).fill(0.5), 44_100));
  assert.equal(pcm.length, 192_000);
  assert.equal(pcm.readInt16LE(0), 16383);
  assert.equal(pcm.readInt16LE(pcm.length - 2), 16383);
});

test('empty and silent input remain distinguishable from speech', () => {
  assert.equal(encodeVoice(new Float32Array(0), 48000).byteLength, 0);
  const pcm = Buffer.from(encodeVoice(new Float32Array(4800), 48000));
  assert.equal(pcm.length, 3200);
  assert.ok(pcm.every(value => value === 0));
});
