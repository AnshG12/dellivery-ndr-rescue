"""Recognize a bounded English delivery turn. Audio and hypotheses stay in memory."""

from array import array
import re
import sys

from pocketsphinx import Decoder


audio = sys.stdin.buffer.read(192001)
if not 3200 <= len(audio) <= 192000 or len(audio) % 2:
    sys.exit(0)

samples = array('h', audio)
if sys.byteorder != 'little':
    samples.byteswap()
if sum(sample * sample for sample in samples) < len(samples) * 120 ** 2:
    sys.exit(0)

decoder = Decoder(samprate=16000, loglevel='ERROR')
decoder.start_utt()
decoder.process_raw(audio, False, True)
decoder.end_utt()
hypothesis = decoder.hyp()
if hypothesis is None:
    sys.exit(0)

text = hypothesis.hypstr.strip()
if text in {'yes', 'yes please', 'yes correct', 'confirm'}:
    if hypothesis.prob >= 0.55:
        print(text)
elif text in {'stop', 'no', 'no thanks', 'no thank you', 'change slot'}:
    if hypothesis.prob >= 0.30:
        print('no' if text == 'no thank you' else text)
elif hypothesis.prob >= 0.27:
    day = r'(?:today|tomorrow|day after tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)'
    slot = r'(?:morning|afternoon|evening)'
    if re.fullmatch(rf'(?:(?:actually|please|make it) )?(?:{day}(?: {slot})?|{slot})(?: please| instead)?', text):
        print(text)
