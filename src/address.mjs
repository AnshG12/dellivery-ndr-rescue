import { isGreeting } from './dialogue.mjs';

const pinLabel = /^(?:pincode|pin(?:\s*code)?|postal code|पिन\s*कोड|பின்\s*கோடு)(?=$|[\s:=])\s*[:=]?\s*(?:is\s+)?/iu;
const landmarkLabel = /^(?:landmark|near|next\s+to|beside|opposite|ke\s+paas|लैंडमार्क|அடையாளம்)(?=$|[\s:=])\s*[:=]?\s*(?:is\s+)?/iu;
const landmarkSuffix = /\s+(?:ke\s+paas|के\s+पास|அருகில்)[.。।]?$/iu;
const cityLabel = /^(?:city|शहर|நகரம்)(?:\s*[:=]\s*|\s+)(?:is\s+)?/iu;
const addressLabel = /^(?:(?:full\s+|new\s+|corrected\s+)?address|line\s*1)\s*[:=]\s*/i;
const preamble = /^(?:(?:the )?address is wrong|house no\.? is missing|ghar ka number missing tha|address galat hai|पता गलत है|முகவரி தவறு)[.!।\s]+(?:it is\s+)?/iu;
const editableFields = ['line1', 'landmark', 'pincode', 'city'];

const copy = {
  en: {
    opening: 'Hi, this is Dellivery. We couldn’t locate your delivery address.',
    line1: 'Please send your house or flat number and street or building name.',
    clarifyLine1: 'Could you confirm the house or flat number and give the full street or building name? For example, “Flat 12, Cedar Court”.',
    landmark: 'What is a nearby landmark? For example, “landmark: city library”.',
    pincode: 'Please send your six-digit delivery pincode.',
    city: 'Which city is the address in?',
    invalid: 'That pincode is invalid. Please send a six-digit pincode.',
    unserved: 'That pincode is unserviceable. Please check it and send the correct six-digit pincode.',
    conflict: 'I found more than one pincode. Please send just the correct six-digit pincode.',
    unavailable: 'I couldn’t verify the pincode right now. Please send it again to retry the check.',
    review: 'Please check the corrected address and reply “yes” to update it, or send a correction.',
    edit: 'Tell me which detail to change. For example, “pincode: 400021” or “landmark: city library”.',
    rejected: 'The transport system could not save that address. Please check the details and send the corrected pincode or address.',
    updated: 'Your delivery address has been updated in the transport system.'
  },
  hinglish: {
    opening: 'Hi, Dellivery se. Humein aapka delivery address nahi mila.',
    line1: 'Apna ghar ya flat number aur street ya building ka naam bhejiye.',
    clarifyLine1: 'Ghar ya flat number saaf nahi hai. Number ke saath street ya building ka poora naam bhejiye.',
    landmark: 'Paas ka landmark batayiye.',
    pincode: 'Apna 6-digit delivery pincode bhejiye.',
    city: 'Yeh address kis city mein hai?',
    invalid: 'Yeh pincode valid nahi hai. Sahi 6-digit pincode bhejiye.',
    unserved: 'Is pincode par delivery available nahi hai. Pincode check karke sahi 6-digit pincode bhejiye.',
    conflict: 'Ek se zyada pincode mile. Sirf sahi 6-digit pincode bhejiye.',
    unavailable: 'Abhi pincode verify nahi ho saka. Dobara check ke liye pincode bhejiye.',
    review: 'Address check karke update ke liye “haan” likhiye, ya correction bhejiye.',
    edit: 'Batayiye kaunsi detail badalni hai, jaise pincode ya landmark.',
    rejected: 'Address save nahi ho saka. Details check karke sahi pincode ya address bhejiye.',
    updated: 'Aapka delivery address transport system mein update ho gaya hai.'
  },
  hi: {
    opening: 'नमस्ते, यह Dellivery है। हमें आपका डिलीवरी पता नहीं मिला।',
    line1: 'कृपया घर या फ़्लैट का नंबर और सड़क या इमारत का नाम भेजें।',
    clarifyLine1: 'घर या फ़्लैट का नंबर स्पष्ट नहीं है। कृपया नंबर के साथ सड़क या इमारत का पूरा नाम भेजें।',
    landmark: 'कृपया पास की कोई पहचान वाली जगह बताएं।',
    pincode: 'कृपया डिलीवरी का छह अंकों वाला पिनकोड भेजें।',
    city: 'यह पता किस शहर में है?',
    invalid: 'यह पिनकोड मान्य नहीं है। कृपया छह अंकों वाला पिनकोड भेजें।',
    unserved: 'इस पिनकोड पर डिलीवरी उपलब्ध नहीं है। कृपया सही छह अंकों वाला पिनकोड भेजें।',
    conflict: 'एक से अधिक पिनकोड मिले हैं। कृपया केवल सही छह अंकों वाला पिनकोड भेजें।',
    unavailable: 'अभी पिनकोड की जाँच नहीं हो पाई। कृपया पिनकोड दोबारा भेजें।',
    review: 'सही किया गया पता जाँचें। अपडेट करने के लिए “हाँ” लिखें या सुधार भेजें।',
    edit: 'बताएं कि क्या बदलना है, जैसे पिनकोड या पास की पहचान वाली जगह।',
    rejected: 'पता सेव नहीं हो पाया। कृपया जानकारी जाँचकर सही पिनकोड या पता भेजें।',
    updated: 'आपका डिलीवरी पता ट्रांसपोर्ट सिस्टम में अपडेट हो गया है।'
  },
  ta: {
    opening: 'வணக்கம், இது Dellivery. உங்கள் டெலிவரி முகவரியைக் கண்டுபிடிக்க முடியவில்லை.',
    line1: 'வீடு அல்லது குடியிருப்பு எண்ணையும் தெரு அல்லது கட்டிடத்தின் பெயரையும் அனுப்புங்கள்.',
    clarifyLine1: 'வீடு அல்லது குடியிருப்பு எண் தெளிவாக இல்லை. எண்ணுடன் தெரு அல்லது கட்டிடத்தின் முழுப் பெயரையும் அனுப்புங்கள்.',
    landmark: 'அருகில் உள்ள அடையாள இடத்தைக் குறிப்பிடுங்கள்.',
    pincode: 'ஆறு இலக்க டெலிவரி பின்கோடை அனுப்புங்கள்.',
    city: 'இந்த முகவரி எந்த நகரத்தில் உள்ளது?',
    invalid: 'இந்தப் பின்கோடு செல்லாது. ஆறு இலக்க பின்கோடை அனுப்புங்கள்.',
    unserved: 'இந்தப் பின்கோடு பகுதியில் டெலிவரி இல்லை. சரியான ஆறு இலக்க பின்கோடை அனுப்புங்கள்.',
    conflict: 'ஒன்றுக்கு மேற்பட்ட பின்கோடுகள் உள்ளன. சரியான ஆறு இலக்க பின்கோடை மட்டும் அனுப்புங்கள்.',
    unavailable: 'இப்போது பின்கோடைச் சரிபார்க்க முடியவில்லை. மீண்டும் அனுப்புங்கள்.',
    review: 'முகவரியைச் சரிபார்த்து புதுப்பிக்க “ஆம்” என்று பதிலளியுங்கள் அல்லது திருத்தத்தை அனுப்புங்கள்.',
    edit: 'பின்கோடு அல்லது அடையாள இடம் போன்ற எந்த விவரத்தை மாற்ற வேண்டும் என்று சொல்லுங்கள்.',
    rejected: 'முகவரியைச் சேமிக்க முடியவில்லை. சரியான பின்கோடு அல்லது முகவரியை அனுப்புங்கள்.',
    updated: 'உங்கள் டெலிவரி முகவரி போக்குவரத்து அமைப்பில் புதுப்பிக்கப்பட்டது.'
  }
};

export function addressCopy(language) {
  return Object.hasOwn(copy, language) ? copy[language] : copy.en;
}

export function addressLanguage(text, current = 'en') {
  if (/\p{Script=Tamil}/u.test(text)) return 'ta';
  if (/\p{Script=Devanagari}/u.test(text)) return 'hi';
  if (/\b(?:haan|galat|ke paas|ghar ka|sahi hai|pincode hai|parso|chahiye|bhej do|nahi|karo|kaun jeeta|accha phone|pagal|bekaar|paise|karna hai|abhi|hoon|wapas)\b/i.test(text)) return 'hinglish';
  if (/\b(?:address is|full address|house number is|house no is|could you|can you|can i|i (?:want|was|never)|tomorrow|send me|give me|please come)\b/i.test(text)) return 'en';
  return current;
}

function normalizeDigits(text) {
  return text.normalize('NFKC').replace(/[०-९௦-௯]/gu, digit => {
    const code = digit.codePointAt(0);
    return String(code - (code >= 0x0be6 ? 0x0be6 : 0x0966));
  });
}

const clean = (value, max = 200) => value?.trim().replace(/^[\s:=-]+|[\s.।。]+$/gu, '').slice(0, max) ?? '';
const homeNumber = /(?<!\d)\d{1,4}(?!\d)/u;
const leadingNumber = /^(?:[a-z]{1,2}-)?\d{1,4}[a-z]?(?=$|[\s,/-])/iu;
const unitLabel = /\b(?:flat|house|ghar|plot|unit|door|floor|block|sector|no|number)\b|मकान|फ़्लैट|घर|வீட்டு|குடியிருப்பு|எண்/iu;
const placeLabel = /\b(?:street|st|road|rd|lane|avenue|ave|cross|marg|nagar|colony|park|building|tower|apartments?|society|complex|court|layout|vihar|enclave|residency)\b|सड़क|गली|इमारत|बिल्डिंग|தெரு|கட்டிடம்/iu;
const shortNumberFragment = /^(?:[\p{L}\p{M}.'’-]+\s+)?\d{1,4}[a-z]?$/iu;
const nonAddressNumber = /@|https?:|\d{7,}|\d\s*%|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:discount|refund|phone number|order number|awb|otp)\b/iu;
const pinCorrectionLead = /^(?:(?:sorry|actually|it is|the correct one is|wrong pin is|माफ़ कीजिए|மன்னிக்கவும்)(?:[,!\s]+|$))+/iu;
const looksLikePlace = text => /\p{L}/u.test(text) && !/@|https?:|\d{7,}/i.test(text);

function classifyAddressLine(raw) {
  const line = normalizeDigits(raw ?? '');
  if (!homeNumber.test(line) || nonAddressNumber.test(line)) return '';
  const hasPlaceType = placeLabel.test(line) || /\b[\p{L}\p{M}]+ house\b/iu.test(line);
  const addressShape = leadingNumber.test(line) || unitLabel.test(line) || hasPlaceType;
  if (!addressShape) return shortNumberFragment.test(line.split(',')[0]) ? 'unclear' : '';
  const names = (line.replace(/\d+[a-z]?/giu, '').match(/[\p{L}\p{M}]+/gu) ?? [])
    .filter(word => !unitLabel.test(word) && !placeLabel.test(word) && !/^(?:address|at|the|in|on|is|ka|का)$/iu.test(word));
  const minimum = hasPlaceType ? 1 : 2;
  return names.length >= minimum ? 'complete' : 'unclear';
}

export function readAddress(text, draft) {
  const input = normalizeDigits(text).trim().replace(preamble, '').replace(addressLabel, '')
    .replace(/\s+(?=(?:pincode|pin\s*code|pin|landmark|near|next\s+to|beside|opposite|पिन\s*कोड|பின்\s*கோடு)(?:\s|:))/giu, ',')
    .replace(/\s+(?=city\s*[:=])/gi, ',');
  const fields = {};
  const pins = new Set();
  const parts = [];

  const collectPin = value => pins.add(clean(value, 30).replace(/[\s-]/g, ''));
  for (const chunk of input.split(/[,;\n]+/u)) {
    let part = clean(chunk);
    if (!part) continue;
    if (pinLabel.test(part)) {
      collectPin(part.replace(pinLabel, ''));
      continue;
    }
    const barePin = /^(\d{3,10})(?:\s+(?:is correct|hai|है))?$/iu.exec(part.replace(pinCorrectionLead, ''));
    if (barePin && (draft.line1 || barePin[1].length >= 5 || Object.keys(fields).length || parts.length)) {
      collectPin(barePin[1]);
      continue;
    }
    const trailingPin = /\s+-?\s*(\d{5,6})(?:\s+(?:hai|है))?$/iu.exec(part);
    if (trailingPin) {
      collectPin(trailingPin[1]);
      part = clean(part.slice(0, trailingPin.index));
    }
    if (landmarkLabel.test(part) || landmarkSuffix.test(part)) {
      fields.landmark = clean(part.replace(landmarkLabel, '').replace(landmarkSuffix, ''));
    } else if (cityLabel.test(part)) {
      fields.city = clean(part.replace(cityLabel, ''), 100);
    } else if (trailingPin && fields.landmark && looksLikePlace(part) && !/\d/.test(part)) {
      fields.city = clean(part, 100);
    } else {
      parts.push(part.replace(addressLabel, ''));
    }
  }

  const line1 = parts.join(', ');
  const lineType = classifyAddressLine(line1);
  const hasLine1 = classifyAddressLine(draft.line1) === 'complete';
  if (lineType === 'complete') {
    fields.line1 = clean(line1);
  } else if (hasLine1 && parts.length === 1 && !/\d/u.test(line1) && !isGreeting(line1) && looksLikePlace(line1) && pins.size === 0) {
    if (!draft.landmark && !fields.landmark) fields.landmark = clean(line1);
    else if (draft.landmark && !draft.city) fields.city = clean(line1, 100);
  }

  for (const key of Object.keys(fields)) {
    if (!fields[key] || (key !== 'line1' && !looksLikePlace(fields[key]))) delete fields[key];
  }
  const candidate = [...pins][0];
  return {
    fields,
    unclearLine1: lineType === 'unclear',
    pinProvided: pins.size > 0,
    pinOnly: pins.size > 0 && Object.keys(fields).length === 0 && parts.every(part => !part.replace(pinCorrectionLead, '')),
    pinConflict: pins.size > 1,
    pin: pins.size === 1 && /^\d{6}$/.test(candidate) ? candidate : null
  };
}

export function nextAddressField(draft) {
  if (classifyAddressLine(draft.line1) !== 'complete') return 'line1';
  return editableFields.find(key => key === 'pincode' ? !draft.pinVerified : !draft[key]);
}

export function addressPayload(draft) {
  const { line1, landmark, city, pincode } = draft;
  return { line1, landmark, city, pincode };
}

export function addressReview(draft) {
  return `${addressCopy(draft.language).review} ${draft.line1}, ${draft.landmark}, ${draft.city} ${draft.pincode}.`;
}
