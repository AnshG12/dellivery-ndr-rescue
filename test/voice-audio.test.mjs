import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeVoice } from '../public/voice-audio.mjs';

test('microphone audio encodes to 16 kHz signed little-endian PCM', () => {
  const pcm = Buffer.from(encodeVoice(Float32Array.of(0.5, 0.5, 0.5, -0.5, -0.5, -0.5), 48000));
  assert.deepEqual([...pcm], [0, 64, 0, 192]);
});

test('44.1 kHz microphone audio is resampled and the six-second limit is enforced', () => {
  const pcm = Buffer.from(encodeVoice(new Float32Array(44_100 * 7).fill(0.5), 44_100));
  assert.equal(pcm.length, 192_000);
  assert.equal(pcm.readInt16LE(0), 16384);
  assert.equal(pcm.readInt16LE(pcm.length - 2), 16384);
});

test('empty and silent input remain distinguishable from speech', () => {
  assert.equal(encodeVoice(new Float32Array(0), 48000).byteLength, 0);
  const pcm = Buffer.from(encodeVoice(new Float32Array(4800), 48000));
  assert.equal(pcm.length, 3200);
  assert.ok(pcm.every(value => value === 0));
});

test('decoded 16-bit recordings keep the original sample values', () => {
  const original = [-32768, -17614, -120, -1, 0, 1, 120, 17615, 32767];
  const decoded = Float32Array.from(original, sample => sample / 32768);
  const pcm = new DataView(encodeVoice(decoded, 16_000));
  assert.deepEqual(original.map((_, index) => pcm.getInt16(index * 2, true)), original);
});
