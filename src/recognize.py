"""Recognize a bounded English delivery turn. Audio and hypotheses stay in memory."""

from array import array
import json
import os
import re
import sys


DAY = r'(?:day after tomorrow|today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)'
TIME = r'(?:morning|afternoon|evening)'
SCHEDULE = rf'(?:{DAY}(?: {TIME})?|{TIME})'
SHORT_REQUEST = re.compile(rf'(?:(?:actually|please|make it) )?{SCHEDULE}(?: please| instead)?')
RECOVERABLE_REQUEST = re.compile(
    rf'(?:(?:(?:can|could|would) you )?(?:please )?deliver(?:ed)?(?: (?:it|the parcel|the package))?(?: on)?'
    rf'|actually|please|make it)? *(?P<schedule>{DAY} {TIME})(?: please| instead)?'
)
UNSAFE_RECOVERY = re.compile(r"\b(?:no|not|never|don't|can't|cannot|stop|return|cancel|or|maybe|unless|if|yes|confirm)\b")


def recover_slot(result):
    """Use the full hypothesis to recover a slot, with confidence on each slot word."""
    words = result.get('result', [])
    text = ' '.join(word['word'] for word in words)
    match = RECOVERABLE_REQUEST.fullmatch(text)
    if not match:
        return ''
    start = len(text[:match.start('schedule')].split())
    schedule = match['schedule']
    part = words[start:start + len(schedule.split())]
    return schedule if all(word.get('conf', 0) >= 0.8 for word in part) else ''


def recognize(audio, model_path):
    if not 3200 <= len(audio) <= 192000 or len(audio) % 2:
        return ''

    samples = array('h', audio)
    if sys.byteorder != 'little':
        samples.byteswap()
    if sum(sample * sample for sample in samples) < len(samples) * 120 ** 2:
        return ''

    from pocketsphinx import Decoder

    decoder = Decoder(samprate=16000, loglevel='ERROR')
    decoder.start_utt()
    decoder.process_raw(audio, False, True)
    decoder.end_utt()
    hypothesis = decoder.hyp()
    text = hypothesis.hypstr.strip() if hypothesis else ''
    probability = hypothesis.prob if hypothesis else 0

    if text in {'yes', 'yes please', 'yes correct', 'confirm'} and probability >= 0.55:
        return text
    if text in {'stop', 'no', 'no thanks', 'no thank you', 'change slot'} and probability >= 0.30:
        return 'no' if text == 'no thank you' else text
    if probability >= 0.27 and SHORT_REQUEST.fullmatch(text):
        return text

    if not model_path or UNSAFE_RECOVERY.search(text):
        return ''
    try:
        from vosk import KaldiRecognizer, Model, SetLogLevel

        SetLogLevel(-1)
        model = Model(model_path)
        recognizer = KaldiRecognizer(model, 16000)
        recognizer.SetWords(True)
        recognizer.AcceptWaveform(audio)
        return recover_slot(json.loads(recognizer.FinalResult()))
    except (ImportError, OSError, ValueError, RuntimeError):
        return ''


if __name__ == '__main__':
    text = recognize(sys.stdin.buffer.read(192001), os.environ.get('VOICE_SLOT_MODEL'))
    if text:
        print(text)
