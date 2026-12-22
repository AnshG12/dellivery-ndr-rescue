import { languages } from './dialogue.mjs';

const fields = ['line1', 'landmark', 'pincode', 'city'];
const reasons = ['ADDRESS_ISSUE', 'CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED', 'COD_NOT_READY', 'CUSTOMER_REFUSED'];
const actions = ['address', 'reattempt', 'payment-mode', 'rto'];
const slots = ['morning', 'afternoon', 'evening'];

// Only these delivery-support words are serialized. An unknown token excludes the
// entire turn, so an unlabeled address or name cannot leak via a partial match.
const vocabulary = new Set(`
  a about accept actually after again all already am and any anyone are around arrive arrives as ask at attempt afternoon
  back bank be before better both book booking bring but buy by call called calling can can't cancel card cash change choose
  close come confirm confirmation contact correct could cricket current day decide decided deciding declined deliver delivery
  didn't did do does don't driver either else evening ever explain free from give go good had has hasn't have help here
  him home how human i if in instead is it it's later leave let like link make me message messages missed morning my
  need neither never next no no more not now of off office okay on once one online only operator or order ordered our out
  package parcel pay payment people phone please prepaid put qr recommend refund remove reschedule return returned rather
  said saturday schedule score seller send sent set settle shipment should slot sorry stop sunday support sure switch take
  tell text than thank thanks that that's the them then these there they this time to today tomorrow too travelling try
  tuesday unable unsubscribe up upi us use useless very want was wasn't wasting way weather wednesday week were what
  when where which who why will with won't work works would wrong yes yesterday yet you your friday monday thursday
  available amount percent percentage discount idiots idiot worst company hell anymore receive swing prefer possible suitable
  i'd i'll i'm we've couldn't wouldn't
  ab abhi aaj aa accha achha band baar bas batao batayiye bhej bhejna bhejiye bhaiya bilkul chahiye chalega card cancel do
  dopahar dimaag fir galat ghar haan hai ho hoon hi iska jugaad jao jeeta kaho kal kar karna karta kijiye kiya ko kyun kaun
  kya le lekin lo log lunga main maine mat mein mujhe nahi naye parso paise pay pe pehle phir rahega raha sakta
  sahi shaam subah tha thi theek toh tum usi wala wapas waise pagal bekaar match karo ek
  आज आप अगर अभी अब आ आइए आना आया ऑर्डर और कर करना करिए करूँ क्या कहाँ कहीं कैसे कैश कृपया कल का कि की कीजिए को कोई
  गया घर चाहिए जी जीता छूट था थी तो था दिन दीजिए दो दोपहर नहीं नकद पे पहले पहुँचा फोन फ़ोन पैसे परसों पाया भेज भेजिए
  बंद माफ़ माफ रद्द मैं मैंने मत मैच में मुझे लेने ले लूँगा लीजिए वापस वापसी वाला वही विक्रेता समय सही सामान सुबह
  सकते सकता संदेश शाम था था नहीं ही हूँ हाँ है हुआ होगा होंगे कृपा यह लेना परेशान बेकार तुम लोग करो कौन भुगतान
  अनलाइन ऑनलाइन दीजिये भेजें सही ठीक अभी रख रहे दीजिए जाइए यूपीआई लिंक हो किया
  ஆம் இல்லை நான் எனக்கு இது இதை இந்த இப்போது இனி இன்னும் இன்று அல்லது அடுத்த அனுப்ப அனுப்புங்கள் அனுப்பாதீர்கள்
  அணுக அழைப்பு ஆன்லைனில் ஆர்டர் எடுக்கவில்லை என்ன எப்படி எப்போது கடை காலை காசு கட்ட கட்டணம் கிடைக்கவில்லை
  கொடுத்தால் கொண்டு கொள்ள கோரிக்கை செய்ய செய்யவில்லை செய்யாதீர்கள் செலுத்த செலுத்தலாமா செலுத்தலாம் சரி செய்தி
  செய்தியும் செய்திகள் டெலிவரி தள்ளுபடி திருப்பி தொகையை தொல்லை நாளை மறுநாள் மதியம் மாலை மன்னிக்கவும் வேண்டும்
  முடியாது மட்டும் மீண்டும் மூலம் நிறுத்த நிறுத்துங்கள் ரத்து போன் போங்கள் பணம் பொருள் பொருளை பயனற்றவர்கள்
  வரும் வர வாருங்கள் வராதீர்கள் வாங்குகிறேன் விற்பனையாளரிடமே விற்பனையாளருக்கு வழியாக வேண்டாம் நீங்க நீங்கள்
  எந்த ஏன் ஜெயித்தார் யார் மேட்ச் முன்கூட்டியே விரும்புகிறேன் அனுப்ப வேண்டாம் செய்யுங்கள்
`.trim().split(/\s+/u));

function mayIntroducePerson(text) {
  const word = String.raw`[\p{L}\p{M}']+`;
  const presentPerson = new RegExp(String.raw`^(?:(?:hi|hey|hello) )?${word}(?: ${word})? (?:here|speaking)$`, 'u');
  const shortIntroduction = new RegExp(String.raw`^(?:मैं|நான்) ${word}$`, 'u');
  return text.split(/[.!?;,।\n]+/u).some(fragment => {
    const clause = fragment.trim().replace(/\s+/gu, ' ');
    return /\b(?:i am|i'm|my name|name is|this is|mera naam|main hoon)\b|मेरा नाम|मैं हूँ|मैं हूं|என் பெயர்|நான் தான்/u.test(clause)
      || /^(?:main .+ (?:hoon|hun)|मैं .+ (?:हूँ|हूं)|நான் .+ (?:தான்|பேசுகிறேன்|இங்கே))(?=$|\s)/u.test(clause)
      || presentPerson.test(clause) || shortIntroduction.test(clause);
  });
}

const parcel = String.raw`(?:parcel|package|shipment|delivery|order)`;
const transferVerb = String.raw`\b(?:deliver|give|hand|leave|drop|bring|send|pass|return)`;
const contact = /\b(?:call|ring|contact|phone|text|message|whatsapp|ping|talk to|speak to)\s+\p{L}|\b(?:call|ring|contact|text|message|ping)$|^(?:please )?phone$/u;
const spokenRecipient = /\b(?:tell|ask)\s+(?!(?:me|us|about|when|where|what|why|how|if)\b)\p{L}/u;
const handoff = new RegExp(String.raw`${transferVerb}\b.*\b(?:to|with|for)\s+\p{L}|\b(?:taken|received|collected|signed for)\s+by\s+\p{L}`, 'u');
const assignedRecipient = new RegExp(String.raw`\b${parcel}\s+(?:is|will be|should be|can be)\s+(?:for|with)\s+\p{L}`, 'u');
const indirectHandoff = new RegExp(String.raw`${transferVerb}\s+(?!(?:a|an|the|this|that|my|your|our)\s)\p{L}[\p{L}\p{M}']*(?:\s+(?:a|the|this|that|my|your|our))?\s+${parcel}\b`, 'u');
const receipt = /(?:^|\s)(?:([\p{L}\p{M}']+)\s+)?(?:(?:will|can|could|should|would)\s+)?(?:take|takes|receive|receives|accept|accepts|collect|collects|sign for|pick up)\b/gu;
const pronouns = new Set(['i', 'we', 'you', 'he', 'she', 'they']);

function mayNameContactOrRecipient(text) {
  return text.split(/[.!?;,।\n]+/u).some(fragment => {
    const clause = fragment.trim();
    // A noun can look like a command after punctuation and case normalization.
    const pastContact = /^(?:sorry )?i (?:missed|answered) (?:a|the|your) call$|^(?:sorry )?phone band tha$/u.test(clause);
    if ((!pastContact && contact.test(clause)) || spokenRecipient.test(clause)) return true;
    if (handoff.test(clause) || assignedRecipient.test(clause) || indirectHandoff.test(clause)) return true;

    // Permit a clear pronoun as the receiver. Any other subject, including an
    // omitted subject, could be an alternate recipient whose name is allowlisted.
    for (const match of clause.matchAll(receipt)) {
      if (!pronouns.has(match[1])) return true;
    }
    return /(?:फ़ोन|फोन|कॉल)\s+(?:कर\p{L}*|कीजिए|दीजिए)|(?:को|से)\s+(?:फ़ोन|फोन|कॉल|बात)|(?:सामान|पार्सल|शिपमेंट)\s+(?:लेने वाला|लेगा|लेगी|ले लीजिए)|(?:को)\s+(?:यह\s+)?(?:सामान|पार्सल)\s+(?:दे|भेज)/u.test(clause)
      || /\b(?:call|phone|message)\s+(?:kar|karo|karna|kijiye)\b|\b(?:parcel|package|order)\s+\p{L}+\s+ko\b|\b\p{L}+\s+ko\s+(?:parcel|package|order)\b/u.test(clause)
      || /அழைக்க\p{L}*|அழையுங்கள்|கூப்பிடு|போன்\s+(?:செய்யுங்கள்|செய்ய|செய்)|(?:பொருளை|பார்சலை|டெலிவரி)\s+(?:பெற|வாங்கு|கொள்ள)/u.test(clause);
  });
}

export function supportText(raw) {
  const normalized = raw.normalize('NFKC').toLowerCase().replace(/[’‘]/gu, "'");
  // Self-introductions are unsafe even when a name is also a vocabulary word.
  if (mayIntroducePerson(normalized)) return null;
  const text = normalized
    .replace(/(?<![\p{L}\p{N}])(?:1[0-2]|[1-9])(?::[0-5]\d)?\s*(am|pm)(?![\p{L}\p{N}])/gu, (time, period) => {
      const hour = Number(time.match(/^\d+/)[0]) % 12 + (period === 'pm' ? 12 : 0);
      return hour < 8 || hour > 21 ? time : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
    })
    .replace(/(?<![\p{L}\p{N}])\d{1,3}\s*%/gu, 'a percentage');
  const tokens = text.match(/[\p{L}\p{M}\p{N}']+|[.!?,।]|[^\s]/gu) ?? [];
  if (!tokens.length || tokens.some(token => !vocabulary.has(token) && !/^[.!?,।]$/u.test(token))) return null;
  return tokens.join(' ');
}

export function promptInput({ text, addressFields = [], language, reason, expectedAddressField,
  pendingAction, proposedDate, proposedSlot, today }) {
  const suppliedFields = fields.filter(field => addressFields.includes(field));
  const message = suppliedFields.length
    ? `Delivery details supplied: ${suppliedFields.join(', ')}. Values are private.`
    : supportText(text);
  if (!message || (!suppliedFields.length && mayNameContactOrRecipient(message))) return null;
  return {
    language: languages.includes(language) ? language : 'en',
    reason: reasons.includes(reason) ? reason : undefined,
    expectedAddressField: fields.includes(expectedAddressField) ? expectedAddressField : undefined,
    pendingAction: actions.includes(pendingAction) ? pendingAction : undefined,
    proposedDate: /^\d{4}-\d{2}-\d{2}$/.test(proposedDate ?? '') ? proposedDate : undefined,
    proposedSlot: slots.includes(proposedSlot) ? proposedSlot : undefined,
    today: /^\d{4}-\d{2}-\d{2}$/.test(today ?? '') ? today : undefined,
    message
  };
}
