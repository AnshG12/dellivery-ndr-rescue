"""Exercise the local slot recovery policy without loading either speech model."""

import unittest

from src.recognize import recover_slot


def recognized(text, confidence=1):
    return {'result': [{'word': word, 'conf': confidence} for word in text.split()]}


class VoiceSlotRecoveryTest(unittest.TestCase):
    def test_recover_clear_slot_from_full_hypothesis(self):
        self.assertEqual(recover_slot(recognized('can you please deliver tomorrow afternoon')), 'tomorrow afternoon')
        self.assertEqual(recover_slot(recognized('please deliver on friday evening')), 'friday evening')
        self.assertEqual(recover_slot(recognized('actually day after tomorrow evening instead')), 'day after tomorrow evening')

    def test_do_not_recover_negation_ambiguity_or_controls(self):
        for text in (
            'do not deliver tomorrow afternoon',
            'tomorrow afternoon or thursday morning',
            'maybe tomorrow afternoon',
            'yes please',
            'confirm',
            'stop',
            'no',
            '',
        ):
            with self.subTest(text=text):
                self.assertEqual(recover_slot(recognized(text)), '')

    def test_require_confidence_on_each_date_and_time_word(self):
        response = recognized('can you please deliver tomorrow afternoon')
        response['result'][-2]['conf'] = 0.55
        self.assertEqual(recover_slot(response), '')
        response['result'][-2]['conf'] = 0.9
        response['result'][3]['conf'] = 0.52
        self.assertEqual(recover_slot(response), 'tomorrow afternoon')
