import { clauses, readIntent } from './intent.mjs';
import { supportText } from './prompt-input.mjs';
import { readTurn } from './schedule.mjs';

const slotCommand = /^\d{4}-\d{2}-\d{2} (?:morning|afternoon|evening)$/i;
const conditional = /\b(?:if|maybe|either|unless|perhaps|might|agar|shayad)\b|अगर|शायद|ஒருவேளை|இருந்தால்/u;
const addressLabel = /(?:^|[,;\n])\s*(?:address|house|flat|landmark|near|city|pin(?:\s*code)?|पिन\s*कोड|लैंडमार्क|பின்\s*கோடு|அடையாளம்)\b/iu;
const slotOnly = /^(?:(?:tomorrow|today|day after tomorrow|morning|afternoon|evening|kal|aaj|parso|subah|dopahar|shaam|कल|आज|परसों|सुबह|दोपहर|शाम|நாளை|மறுநாள்|இன்று|காலை|மதியம்|மாலை)[\s.!।]*)+$/u;
const positiveTiming = /\b(?:(?:please|can you|could you) (?:come|deliver|send|bring)|deliver (?:it |the parcel )?|works|works better|bhej do|aa jao|theek hai)\b|भेज दीजिए|आ जाइए|அனுப்புங்கள்|வாருங்கள்/u;
const negativeTiming = /\b(?:not|don't|didn't|cannot|can't|won't|never|no|nahi|mat)\b|नहीं|मत|வேண்டாம்|வராதீர்கள்/u;
const prepaidRequest = /\b(?:(?:send|give|request) (?:me )?(?:(?:a|the|an) )?(?:official |upi |payment |prepaid )*link|(?:want to|can i|could i|i will) (?:pay|switch|prepay)|switch (?:it )?to prepaid|link bhej do|online pay kar sakta|upi se (?:pay|payment) karna hai)\b|ऑनलाइन भुगतान कर सकता|लिंक भेज|ஆன்லைனில் செலுத்தலாமா|ஆன்லைனில் செலுத்த விரும்பு/u;
const returnRequest = /^(?:(?:please|could you|can you|i would rather)\s+)?(?:return|send (?:it|(?:the|this|my) (?:shipment|parcel|package|order)) back|cancel|refuse delivery)\b|\b(?:i don't want it|nahi chahiye|wapas le jao|wapas bhej do|cancel karo)\b|नहीं चाहिए|वापस ले|वापस\s+भेज\s*(?:दीजिए|दें|दो|िए|ें)|रद्द कीजिए|இனி வேண்டாம்|திருப்பி அனுப்ப|ரத்து செய்ய/u;

export function readFallback(raw, now, parsedAddress) {
  if (parsedAddress?.unclearLine1) return { address: true };
  const text = supportText(raw);
  if (text && conditional.test(text)) return { intent: 'ambiguous' };
  const intent = text ? readIntent(text) : null;
  if (intent === 'prepaid' && !prepaidRequest.test(text)) return { intent: 'question' };
  if (intent === 'rto' && !clauses(text).some(part => returnRequest.test(part))) return { intent: 'question' };
  if (intent && intent !== 'declined') {
    return { intent, turn: readTurn(text, now) };
  }
  if (parsedAddress) {
    // In the address flow, only complete local PIN entries and address-shaped
    // input qualify. Unlabeled conversational replies can resemble a landmark.
    const { fields, pinProvided } = parsedAddress;
    const markedAddress = addressLabel.test(raw) || fields.line1;
    if (markedAddress || (pinProvided && /^[\p{Nd}\s-]+$/u.test(raw))) return { address: true };
    if (intent) return { intent };
    return null;
  }
  if (slotCommand.test(raw)) return { turn: readTurn(raw, now) };
  if (!text) return null;
  const turn = readTurn(text, now);
  if (turn.kind === 'clarify_slot') return { turn };
  if (turn.kind === 'slot' && (slotOnly.test(text) || clauses(text).some(part =>
    positiveTiming.test(part) && !negativeTiming.test(part) && readTurn(part, now).kind === 'slot'))) return { intent, turn };
  return intent === 'declined' ? { intent } : null;
}
