export function clauses(raw) {
  return raw.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'")
    .split(/[.!?;,।\n]+|\b(?:but|however|instead|lekin|magar)\b|लेकिन|मगर|ஆனால்/u)
    .map(part => part.trim()).filter(Boolean);
}

export function requestsOptOut(raw) {
  return clauses(raw).some(part => {
    if (/^(?:what|why|how|if|can i)\b|\b(?:don't|do not|never)\s+(?:want\s+(?:you\s+)?to\s+)?(?:stop|unsubscribe|opt (?:me )?out)\b|(?:मत|नहीं)\s+(?:रोक|बंद)|வேண்டாம்\s+நிறுத்த/u.test(part)) return false;
    return /^(?:please\s+)?stop(?:\s+(?:please|bhejna band karo))?$|\b(?:unsubscribe(?: me)?|opt me out|take me off (?:your |the )?(?:list|messages)|remove (?:me|my number) from (?:your |the )?(?:list|messages))\b/i.test(part)
      || /\b(?:stop|quit)\s+(?:sending\s+(?:(?:me|these|any|more|further)\s+)*(?:messages|texts|notifications|updates)|(?:texting|messaging|contacting|calling|pinging)\s+me)\b|\b(?:do not|don't|never)\s+(?:text|message|contact|call|ping)\s+me\b|\b(?:do not|don't)\s+send\s+me\s+(?:any\s+)?(?:messages|texts|notifications|updates)\b|\bno more\s+(?:messages|texts|calls|notifications)\b/i.test(part)
      || /\b(?:messages?|texts?|calls?|msg|whatsapp|sms)\s+(?:(?:mat|nahi)\s+(?:bhej\w*|kar\w*)|(?:bhejna|karna)\s+band\s+(?:kar\w*|kijiye))\b|\b(?:mat|nahi)\s+(?:bhej\w*|kar\w*)\s+(?:messages?|texts?|calls?|msg|whatsapp|sms)\b/i.test(part)
      || /(?:संदेश|मैसेज|मेसेज|फ़ोन|कॉल|व्हाट्सऐप|व्हाट्सएप|एसएमएस).{0,30}(?:मत\s+(?:भेज|कर)|न\s+(?:भेज|कर)|बंद\s+(?:कर|रख))|(?:செய்தி|மெசேஜ்|அழைப்பு).{0,30}(?:அனுப்ப\s+வேண்டாம்|அனுப்பாதீர்கள்|நிறுத்துங்கள்|செய்யாதீர்கள்)/u.test(part);
  });
}

const disputed = /\b(?:never ordered|did(?:n't| not) order|order hi nahi kiya|not my order|i did not buy)\b|ऑर्डर नहीं किया|ஆர்டர் செய்யவில்லை/u;
const returning = /\b(?:return (?:it|the shipment|the package|this order)|send (?:it|(?:the|this|my) (?:shipment|parcel|package|order)) back|cancel (?:it|this order|my order|karo)|refuse delivery|don't want (?:it|this|the order)(?!\s+to\b)|not interested|nahi chahiye(?:\s+ab)?|wapas (?:le jao|bhej do))\b|नहीं चाहिए|वापस ले|वापस\s+भेज\s*(?:दीजिए|दें|दो|िए|ें)|रद्द कीजिए|இனி வேண்டாம்|திருப்பி அனுப்ப|ரத்து செய்ய/u;
const prepaid = /\b(?:prepaid|upi|(?:pay|payment)\s+(?:online|link)|online\s+(?:pay|payment)|pay by card)\b|ऑनलाइन\s+भुगतान|ஆன்லைனில்\s+செலுத்த/u;
const returnDeclined = /\b(?:don't|do not|never|no need to|would rather not|not going to)(?:\s+want\s+to)?\s+(?:return|cancel|send (?:it|this|(?:the|this|my) (?:shipment|parcel|package|order)) back)\b|\b(?:return|cancel|wapas)\s+(?:nahi|mat)\b|वापस\s+(?:नहीं|मत)|(?:वापस|रद्द).{0,14}(?:मत\s+कर|नहीं\s+कर)|திருப்பி\s+அனுப்ப\s+வேண்டாம்/u;
const prepaidDeclined = /\b(?:don't|do not|cannot|can't|won't|prefer not to)(?:\s+want\s+to)?\s+(?:switch\s+to\s+prepaid|pay\s+(?:online|by (?:card|upi))|prepay|send\s+(?:a|the)\s+payment link)\b|\b(?:no|not)\s+(?:prepaid|upi)\b|\b(?:online|upi|prepaid).{0,18}\b(?:nahi kar|mat bhej)|ऑनलाइन.{0,18}(?:नहीं|मत)|ஆன்லைனில்.{0,24}(?:வேண்டாம்|முடியாது)/u;

export function isInformationalQuestion(raw) {
  const parts = clauses(raw);
  if (parts.length !== 1) return false;
  const [text] = parts;
  return /^(?:how|when|where|why)\s+(?!don't you\b)|^what\s+(?:happens|will happen|does|do|is|are|would)\b|^do i need\b|^will (?:it|the driver|the courier)\b/u.test(text)
    || /\b(?:kaise|kab|kya hoga)\b|(?:कैसे|कब|क्या होगा|कब तक)(?:$|\s)|எப்படி|எப்போது|என்ன ஆகும்/u.test(text);
}

export function isDirectedAbuse(raw) {
  return clauses(raw).some(part =>
    /^(?:tu|tum|aap)(?:\s+(?:log|sab|wale|bilkul|ekdum))*\s+(?:bekaar|bekar|pagal|bewakoof|badtameez|nikamme|nikamma)(?:\s+(?:ho|hai|hain))?$/u.test(part)
    || /^(?:pagal|bewakoof|nikamme)\s+(?:ho(?:\s+kya)?|hai\s+kya)\b/u.test(part)
    || /^(?:you(?: people)? are (?:useless )?idiots?|go to hell)\b/u.test(part)
    || /(?:तुम|आप)(?:\s+(?:लोग|सब|बिल्कुल))*\s+(?:बेकार|पागल|बेवकूफ़)(?=$|\s)|பயனற்றவர்கள்/u.test(part));
}

export function readIntent(raw) {
  const text = raw.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'");
  if (/\b(?:refund|discount|free delivery|coupon|paise wapas)\b|छूट|रिफंड|मुफ़?्त डिलीवरी|पैसे वापस|தள்ளுபடி|இலவச டெலிவரி|பணத்தைத் திருப்பி/u.test(text)) return 'noPromise';
  if (isDirectedAbuse(raw) || /\b(?:idiots?|go to hell|worst company|fuck\w*)\b/u.test(text)) return 'close';

  const signals = new Set();
  for (const part of clauses(text)) {
    const asksAboutAction = isInformationalQuestion(part) || /^(?:how|what|why|when|where|if|will|does|do i|is)\b|^(?:क्या होगा|कैसे|अगर|எப்படி|என்ன ஆகும்)/u.test(part);
    const noReturn = returnDeclined.test(part);
    const noPrepaid = prepaidDeclined.test(part);
    if (noReturn || noPrepaid) signals.add('declined');
    if (asksAboutAction && (returning.test(part) || prepaid.test(part) || /\b(?:link|payment|return)\b|लिंक|वापसी|இணைப்பு/u.test(part))) {
      signals.add('question');
      continue;
    }
    if (!noReturn && disputed.test(part)) signals.add('disputed');
    else if (!noReturn && returning.test(part)) signals.add('rto');
    if (!noPrepaid && prepaid.test(part)) signals.add('prepaid');
  }

  const positive = [...signals].filter(signal => ['rto', 'disputed', 'prepaid'].includes(signal));
  if (positive.length > 1 && !(positive.length === 2 && signals.has('rto') && signals.has('disputed'))) return 'ambiguous';
  if (positive.length && (signals.has('question') || signals.has('declined'))) return 'ambiguous';
  if (positive.length) return signals.has('disputed') ? 'disputed' : positive[0];
  if (signals.has('declined')) return 'declined';
  if (signals.has('question')) return 'question';
  if (/\b(?:cricket score|match kaun|recommend a|accha phone|weather today|joke)\b|मैच कौन|மேட்ச் யார்/u.test(text)) return 'redirect';
  return null;
}
