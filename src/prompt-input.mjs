import { languages, outcomes } from './dialogue.mjs';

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
  hello hey hi him home how human i if in instead is it it's later leave let like link make me message messages missed morning my
  need neither never next no no more not now of off office okay on once one online only operator or order ordered our out
  package parcel pay payment people phone please prepaid put qr recommend refund remove reschedule return returned rather
  said saturday schedule score seller send sent set settle shipment should slot sorry stop sunday support sure switch take
  tell text than thank thanks that that's the them then these there they this time to today tomorrow too travelling try
  tuesday unable unsubscribe up upi us use useless very want was wasn't wasting way weather wednesday week were what
  we when where which who why will with won't work works would wrong yes yesterday yet you your friday monday thursday
  available amount percent percentage discount idiots idiot worst company hell anymore receive swing prefer possible suitable
  i'd i'll i'm we've couldn't wouldn't
  address address's access an apartment appointment arriving away available back because building busy caught check city code correct
  corrected correcting confirm confused convenient delay delayed detail details digit digits direction directions
  downstairs due earlier entry exact expecting explain field fix floor gate get gets got guard guess he held house inside
  issue item job keep know landmark late latest location locked long mail meet meeting minute minutes new nobody
  merchant number open opened outside pickup pin pincode place point reach reception receive received replacement
  resident road route safe shift split still street stuck suggest suit suits unavailable unlock update upstairs wait waiting
  whole without window yesterday didn't wasn't aren't hasn't won't
  ab abhi aaj aa accha achha band baar bas batao batayiye bhej bhejna bhejiye bhaiya bilkul chahiye chalega card cancel do
  dopahar dimaag fir galat ghar haan hai ho hoon hi iska jugaad jao jeeta kaho kal kar karna karta kijiye kiya ko kyun kaun
  kya le lekin lo log lunga main maine mat mein mujhe nahi naye parso paise pay pe pehle phir rahega raha sakta
  sahi shaam subah tha thi theek toh tum usi wala wapas waise pagal bekaar match karo ek
  aane aaoge aur badal badalna bagair baje bas bata dijiye dikkat diye dusra galti hai idhar kaam kahan karwa koi
  cod de dena deta ka kab ke laga lagta liye mil milega milta naam naya nikal par pata pahunch pincode pooch puch rahe rahi rahunga ruk samajh se sirf tak
  namaste tab thoda waqt wajah wahan yahan ye yeh zaroori zyada
  आज आप अगर अभी अब आ आइए आना आया ऑर्डर और कर करना करिए करूँ क्या कहाँ कहीं कैसे कैश कृपया कल का कि की कीजिए को कोई
  गया घर चाहिए जी जीता छूट था थी तो था दिन दीजिए दो दोपहर नहीं नकद पे पहले पहुँचा फोन फ़ोन पैसे परसों पाया भेज भेजिए
  बंद माफ़ माफ रद्द मैं मैंने मत मैच में मुझे लेने ले लूँगा लीजिए वापस वापसी वाला वही विक्रेता समय सही सामान सुबह
  सकते सकता संदेश शाम था था नहीं ही हूँ हाँ है हुआ होगा होंगे कृपा यह लेना परेशान बेकार तुम लोग करो कौन भुगतान
  अनलाइन ऑनलाइन दीजिये भेजें सही ठीक अभी रख रहे दीजिए जाइए यूपीआई लिंक हो किया
  पता पते बदल बदलना गलत नंबर सड़क बिल्डिंग पिनकोड पिन कोड दरवाज़ा गेट दफ़्तर काम पर कार्यालय व्यस्त वापस
  नमस्ते इस इसे उसी के पास या तय भरना चाहता रखना भेजने डिलीवरी पहुँच ठीक-ठीक करीब कितने बजे बाद पहले उपलब्ध समय तक इंतज़ार वजह दिक्कत पूछ जानना समझ दीजिए चाहिए
  ஆம் இல்லை நான் எனக்கு இது இதை இந்த இப்போது இனி இன்னும் இன்று அல்லது அடுத்த அனுப்ப அனுப்புங்கள் அனுப்பாதீர்கள்
  அணுக அழைப்பு ஆன்லைனில் ஆர்டர் எடுக்கவில்லை என்ன எப்படி எப்போது கடை காலை காசு கட்ட கட்டணம் கிடைக்கவில்லை தயவுசெய்து பார்சலை
  கொடுத்தால் கொண்டு கொள்ள கோரிக்கை செய்ய செய்யவில்லை செய்யாதீர்கள் செலுத்த செலுத்தலாமா செலுத்தலாம் சரி செய்தி
  செய்தியும் செய்திகள் டெலிவரி தள்ளுபடி திருப்பி தொகையை தொல்லை நாளை மறுநாள் மதியம் மாலை மன்னிக்கவும் வேண்டும்
  முடியாது மட்டும் மீண்டும் மூலம் நிறுத்த நிறுத்துங்கள் ரத்து போன் போங்கள் பணம் பொருள் பொருளை பயனற்றவர்கள்
  வரும் வர வாருங்கள் வராதீர்கள் வாங்குகிறேன் விற்பனையாளரிடமே விற்பனையாளருக்கு வழியாக வேண்டாம் நீங்க நீங்கள்
  எந்த ஏன் ஜெயித்தார் யார் மேட்ச் முன்கூட்டியே விரும்புகிறேன் அனுப்ப வேண்டாம் செய்யுங்கள்
  முகவரி முகவரியை மாற்ற மாற்றுவது தவறு பின்கோடு அஞ்சல் குறியீடு அடையாளம் வீட்டு எண் தெரு அருகில்
  வணக்கம் இந்தப் கார்டு வேலை வேலைக்கு சென்றேன் அலுவலகம் வீட்டில் இல்லை இருந்தேன் வருமா சரியான நேரம் வரை பிறகு முன் காத்திருக்க
  ஆர்டரை வந்து முடியுமா
`.trim().split(/\s+/u));

function mayIntroducePerson(text) {
  const word = String.raw`[\p{L}\p{M}']+`;
  const presentPerson = new RegExp(String.raw`^(?:(?:hi|hey|hello) )?${word}(?: ${word})? (?:here|speaking)$`, 'u');
  const shortIntroduction = new RegExp(String.raw`^(?:मैं|நான்) ${word}$`, 'u');
  return text.split(/[.!?;,।\n]+/u).some(fragment => {
    const clause = fragment.trim().replace(/\s+/gu, ' ');
    const availability = /^(?:i am|i'm) (?:still |currently )?(?:(?:not )?at (?:home|work|the office)|(?:not )?home|out|away|busy|deciding)(?=$| (?:until|today|tomorrow|but|and)\b)/u;
    return /\b(?:i am|i'm)\b/u.test(clause.replace(availability, ''))
      || /\b(?:my name|name is|this is|mera naam|main hoon)\b|मेरा नाम|मैं हूँ|मैं हूं|என் பெயர்|நான் தான்/u.test(clause)
      || /^(?:main .+ (?:hoon|hun)|मैं .+ (?:हूँ|हूं)|நான் .+ (?:தான்|பேசுகிறேன்|இங்கே))(?=$|\s)/u.test(clause)
      || presentPerson.test(clause) || shortIntroduction.test(clause);
  });
}

const parcel = String.raw`(?:parcel|package|shipment|delivery|order)`;
const transferVerb = String.raw`\b(?:deliver|give|hand|leave|drop|bring|send|pass|return)`;
const contact = /\b(?:call|ring|contact|phone|text|message|whatsapp|ping|talk to|speak to)\s+\p{L}|\b(?:call|ring|contact|text|message|ping)$|^(?:please )?phone$/u;
const directContactQuestion = /^(?:(?:can|could|would) (?:you|the driver|the courier) |please )?(?:call|text|message) (?:me|us)(?: before (?:you arrive|arriving|delivery)| when (?:you|they|the driver|the courier) (?:arrive|arrives)| tomorrow| today)?$/u;
const sellerReturn = /^(?:(?:please|can you|could you|i would rather) )?(?:return (?:it|(?:the|this) (?:parcel|shipment|package|order))|send (?:it|(?:the|this) (?:parcel|shipment|package|order)) back) to the seller$/u;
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
    if ((!pastContact && !directContactQuestion.test(clause) && contact.test(clause)) || spokenRecipient.test(clause)) return true;
    const transfer = clause.replace(/\bswitch to prepaid\b/gu, 'switch payment mode');
    if ((!sellerReturn.test(clause) && handoff.test(transfer)) || assignedRecipient.test(clause) || indirectHandoff.test(clause)) return true;

    // Permit a clear pronoun as the receiver. Any other subject, including an
    // omitted subject, could be an alternate recipient whose name is allowlisted.
    for (const match of clause.matchAll(receipt)) {
      if (!pronouns.has(match[1])) return true;
    }
    return /\bwill (?:will|can|could|should|is|was|has|had)\b|\b(?:will|morning|evening|tomorrow|aaj|kal) (?:will |is |was )?(?:at (?:work|home)|home|here|there|around|busy)\b/u.test(clause)
      || /(?:फ़ोन|फोन|कॉल)\s+(?:कर\p{L}*|कीजिए|दीजिए)|(?:को|से)\s+(?:फ़ोन|फोन|कॉल|बात)|(?:सामान|पार्सल|शिपमेंट)\s+(?:लेने वाला|लेगा|लेगी|ले लीजिए)|(?:को)\s+(?:यह\s+)?(?:सामान|पार्सल)\s+(?:दे|भेज)/u.test(clause)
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
  const tokens = text.match(/[\p{L}\p{M}\p{N}']+|[.!?,;।]|[^\s]/gu) ?? [];
  if (!tokens.length || tokens.some(token => !vocabulary.has(token) && !/^[.!?,;।]$/u.test(token))) return null;
  return tokens.join(' ');
}

function permittedMessage(text) {
  const message = supportText(text);
  if (!message || mayNameContactOrRecipient(message)) return null;
  // Location values can consist entirely of ordinary delivery words.
  if (/\b(?:near|beside|opposite|landmark is|pincode is|my address is (?!wrong\b|incorrect\b))\s*\p{L}|\b(?:main|new|old) (?:road|street|gate|building)\b/u.test(message)) return null;
  if (message.split(/[,.!?,।]+/u).some(fragment => {
    const clause = fragment.trim();
    return /^(?:[\p{L}\p{M}]+ ){1,3}(?:street|road|gate|building|apartment|flat)$/u.test(clause)
      && !/^(?:what|where|which|how|could|would|can|is|need|outside|inside|on|at|in)\b/u.test(clause);
  })) return null;
  return message;
}

export function promptInput({ text, history = [], addressFields = [], unclearAddressLine = false, language, reason, expectedAddressField,
  pendingAction, proposedDate, proposedSlot, today, allowedActions = [], state }) {
  const suppliedFields = fields.filter(field => addressFields.includes(field));
  const message = unclearAddressLine
    ? 'The customer supplied an unclear house and street line. Values are private.'
    : suppliedFields.length ? `Delivery details supplied: ${suppliedFields.join(', ')}. Values are private.` : permittedMessage(text);
  if (!message) return null;
  const recentMessages = history.slice(-3).flatMap(previous => {
    if (typeof previous !== 'string' || previous.length > 300) return [];
    const safe = permittedMessage(previous);
    return safe ? [safe] : [];
  });
  return {
    language: languages.includes(language) ? language : 'en',
    reason: reasons.includes(reason) ? reason : undefined,
    state: ['awaiting_details', 'awaiting_confirmation', 'scheduled', 'address_updated', 'prepaid_pending', 'rto_confirmed'].includes(state) ? state : undefined,
    allowedActions: outcomes.filter(action => allowedActions.includes(action)),
    expectedAddressField: fields.includes(expectedAddressField) ? expectedAddressField : undefined,
    pendingAction: actions.includes(pendingAction) ? pendingAction : undefined,
    proposedDate: /^\d{4}-\d{2}-\d{2}$/.test(proposedDate ?? '') ? proposedDate : undefined,
    proposedSlot: slots.includes(proposedSlot) ? proposedSlot : undefined,
    today: /^\d{4}-\d{2}-\d{2}$/.test(today ?? '') ? today : undefined,
    message,
    recentMessages: recentMessages.length ? recentMessages : undefined
  };
}
