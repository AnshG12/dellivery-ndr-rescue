export const languages = ['en', 'hinglish', 'hi', 'ta'];
export const outcomes = ['reattempt', 'address', 'payment-mode', 'rto'];
const lines = {
  en: {
    unreachable: 'Hi, this is Dellivery. We couldn’t reach you for your delivery.',
    future: 'Hi, this is Dellivery. We can arrange another delivery attempt.',
    cash: 'Hi, this is Dellivery. Would you like to pay online or choose another delivery slot?',
    refusal: 'Hi, this is Dellivery. The courier reported that the delivery was declined. Would you like us to try again or return the shipment?',
    disputed: 'Hi, this is Dellivery. The courier reported that you may not recognize this order. Would you like to return the shipment or arrange another delivery?',
    chooseSlot: 'Please send a day and one slot: morning, afternoon or evening. For example, “tomorrow afternoon”.',
    chooseDay: 'Which day works for you? You can say “tomorrow” or give a date.',
    chooseTime: 'Which slot works for you, morning, afternoon or evening?',
    invalidDay: 'Please choose today or one of the next three days. Delivery is unavailable on Sundays.',
    expiredDay: 'That delivery day is no longer available.',
    proposeSlot: slot => `I can request delivery for ${slot}. Reply “yes” to book it, or send a different day or slot.`,
    booked: slot => `Your delivery re-attempt is scheduled for ${slot}.`,
    prepaid: 'I can switch this order to prepaid. Reply “yes” to request an official payment link from Dellivery.',
    prepaidDone: 'The TMS requested a payment link. Payment is pending. Use the official link sent by Dellivery.',
    prepaidCurrent: 'This shipment already has a prepaid payment request. Use the official link sent by Dellivery.',
    rto: 'I can mark this shipment for return to the seller. Reply “yes” to confirm the return.',
    rtoDone: 'The return to the seller is confirmed in the transport system. Thank you.',
    noPromise: 'I can help with delivery, but I can’t offer a refund, discount, or free delivery. Would you prefer another delivery attempt or a return?',
    redirect: 'I can help with this shipment. Would you like to arrange delivery or ask about the delivery issue?',
    close: 'I’ll close this chat now. You can contact Dellivery support for help with the shipment.',
    optedOut: 'You’ve opted out. We won’t send you any further messages.',
    reminder: 'This is a reminder from Dellivery about your delivery. Reply here if you’d like help.',
    handoff: 'A Dellivery operator can help with this request.',
    checking: 'I’m with Dellivery support. I’m checking the shipment now.',
    addressHelp: 'Please send your house or flat number, a nearby landmark and the six-digit pincode.',
    thanks: 'Thank you.'
  },
  hinglish: {
    unreachable: 'Hi, Dellivery se. Delivery ke time hum aapse contact nahi kar paaye.',
    future: 'Hi, Dellivery se. Hum delivery dobara arrange kar sakte hain.',
    cash: 'Hi, Dellivery se. Online pay karna hai ya delivery ka naya slot chahiye?',
    refusal: 'Hi, Dellivery se. Courier ke mutabik aapne delivery lene se mana kiya. Dobara delivery chahiye ya shipment wapas bhejna hai?',
    disputed: 'Hi, Dellivery se. Courier ke mutabik aapko yeh order yaad nahi hai. Shipment wapas bhejna hai ya dobara delivery chahiye?',
    chooseSlot: 'Din aur slot batayiye, jaise “kal dopahar”. Subah, dopahar ya shaam chun sakte hain.',
    chooseDay: 'Kaunsa din theek hai, jaise “kal”?',
    chooseTime: 'Subah, dopahar ya shaam mein kaunsa slot theek hai?',
    invalidDay: 'Aaj se agle teen din tak ka koi din chun sakte hain. Sunday ko delivery nahi hoti.',
    expiredDay: 'Woh delivery ka din ab available nahi hai.',
    proposeSlot: slot => `${slot} ke liye delivery karwa sakte hain. Booking ke liye “haan” likhiye, ya doosra slot batayiye.`,
    booked: slot => `Aapki delivery ki dobara koshish ${slot} ke liye book ho gayi hai.`,
    prepaid: 'Order ko prepaid karne aur Dellivery ka official payment link request karne ke liye “haan” likhiye.',
    prepaidDone: 'TMS ne payment link request kar diya hai. Payment pending hai. Dellivery ka official link use karein.',
    prepaidCurrent: 'Is shipment ka prepaid request pehle se hai. Dellivery ka official link use karein.',
    rto: 'Shipment seller ko wapas bhejne ke liye “haan” likhiye.',
    rtoDone: 'Shipment ki return TMS mein confirm ho gayi hai. Shukriya.',
    noPromise: 'Refund, discount ya free delivery offer nahi kar sakte. Dobara delivery chahiye ya return?',
    redirect: 'Main is shipment ki delivery mein help kar sakta hoon. Aapko delivery ka naya slot chahiye?',
    close: 'Main ab chat band kar raha hoon. Shipment ki help ke liye Dellivery support se contact karein.',
    optedOut: 'Aap opt out ho gaye hain. Ab hum aapko aur messages nahi bhejenge.',
    reminder: 'Dellivery ki taraf se delivery ka reminder. Help chahiye toh yahin reply kijiye.',
    handoff: 'Dellivery ka operator is request mein help kar sakta hai.',
    checking: 'Main Dellivery support se hoon. Shipment check kar raha hoon.',
    addressHelp: 'Apna ghar ya flat number, landmark aur 6-digit pincode bhejiye.',
    thanks: 'Shukriya.'
  },
  hi: {
    unreachable: 'नमस्ते, यह Dellivery है। डिलीवरी के समय हम आपसे संपर्क नहीं कर पाए।',
    future: 'नमस्ते, यह Dellivery है। हम दोबारा डिलीवरी की व्यवस्था कर सकते हैं।',
    cash: 'नमस्ते, यह Dellivery है। क्या आप ऑनलाइन भुगतान करना चाहेंगे या डिलीवरी का नया समय चुनना चाहेंगे?',
    refusal: 'नमस्ते, यह Dellivery है। कूरियर ने बताया कि डिलीवरी लेने से मना किया गया। क्या आप दोबारा डिलीवरी चाहते हैं या शिपमेंट वापस भेजना चाहते हैं?',
    disputed: 'नमस्ते, यह Dellivery है। कूरियर ने बताया कि आपको यह ऑर्डर याद नहीं है। क्या इसे वापस भेजें या दोबारा डिलीवरी करें?',
    chooseSlot: 'कृपया दिन और समय बताएं, जैसे “कल दोपहर”। सुबह, दोपहर या शाम चुन सकते हैं।',
    chooseDay: 'कौन सा दिन ठीक रहेगा? आप “कल” लिख सकते हैं।',
    chooseTime: 'सुबह, दोपहर या शाम में कौन सा समय ठीक है?',
    invalidDay: 'आज से अगले तीन दिनों में कोई दिन चुनें। रविवार को डिलीवरी नहीं होती।',
    expiredDay: 'वह डिलीवरी का दिन अब उपलब्ध नहीं है।',
    proposeSlot: slot => `${slot} के लिए डिलीवरी करवा सकते हैं। बुक करने के लिए “हाँ” लिखें या दूसरा समय बताएं।`,
    booked: slot => `दोबारा डिलीवरी ${slot} के लिए तय हो गई है।`,
    prepaid: 'ऑनलाइन भुगतान पर बदलने और Dellivery का आधिकारिक लिंक मंगाने के लिए “हाँ” लिखें।',
    prepaidDone: 'भुगतान लिंक का अनुरोध भेज दिया गया है। भुगतान अभी बाकी है। Dellivery का आधिकारिक लिंक इस्तेमाल करें।',
    prepaidCurrent: 'इस शिपमेंट के ऑनलाइन भुगतान का अनुरोध पहले से है। Dellivery का आधिकारिक लिंक इस्तेमाल करें।',
    rto: 'शिपमेंट विक्रेता को वापस भेजने की पुष्टि के लिए “हाँ” लिखें।',
    rtoDone: 'शिपमेंट की वापसी ट्रांसपोर्ट सिस्टम में दर्ज हो गई है। धन्यवाद।',
    noPromise: 'मैं रिफंड, छूट या मुफ़्त डिलीवरी का वादा नहीं कर सकता। क्या आप दोबारा डिलीवरी या वापसी चाहते हैं?',
    redirect: 'मैं इस शिपमेंट की डिलीवरी में मदद कर सकता हूँ। क्या आपको नया समय चाहिए?',
    close: 'मैं अब यह चैट बंद कर रहा हूँ। शिपमेंट की मदद के लिए Dellivery सपोर्ट से संपर्क करें।',
    optedOut: 'आपने संदेश बंद कर दिए हैं। हम आपको आगे संदेश नहीं भेजेंगे।',
    reminder: 'Dellivery की ओर से डिलीवरी की याद दिलाने का संदेश। मदद चाहिए तो यहीं जवाब दें।',
    handoff: 'Dellivery का ऑपरेटर इस अनुरोध में मदद कर सकता है।',
    checking: 'मैं Dellivery सपोर्ट से हूँ। शिपमेंट की जाँच कर रहा हूँ।',
    addressHelp: 'घर या फ़्लैट का नंबर, पास की पहचान वाली जगह और छह अंकों वाला पिनकोड भेजें।',
    thanks: 'धन्यवाद।'
  },
  ta: {
    unreachable: 'வணக்கம், இது Dellivery. டெலிவரி நேரத்தில் உங்களைத் தொடர்புகொள்ள முடியவில்லை.',
    future: 'வணக்கம், இது Dellivery. மீண்டும் டெலிவரி செய்ய ஏற்பாடு செய்யலாம்.',
    cash: 'வணக்கம், இது Dellivery. ஆன்லைனில் பணம் செலுத்த விரும்புகிறீர்களா அல்லது வேறு டெலிவரி நேரம் வேண்டுமா?',
    refusal: 'வணக்கம், இது Dellivery. டெலிவரி மறுக்கப்பட்டதாக கூரியர் தெரிவித்தார். மீண்டும் டெலிவரி செய்யலாமா அல்லது திருப்பி அனுப்பலாமா?',
    disputed: 'வணக்கம், இது Dellivery. இந்த ஆர்டர் உங்களுடையதா எனச் சந்தேகம் இருப்பதாக கூரியர் தெரிவித்தார். திருப்பி அனுப்பலாமா அல்லது மீண்டும் டெலிவரி செய்யலாமா?',
    chooseSlot: 'நாள் மற்றும் நேரம் சொல்லுங்கள், உதாரணமாக “நாளை மதியம்”. காலை, மதியம் அல்லது மாலை தேர்வு செய்யலாம்.',
    chooseDay: 'எந்த நாள் வசதியாக இருக்கும்? “நாளை” என்று சொல்லலாம்.',
    chooseTime: 'காலை, மதியம் அல்லது மாலை இதில் எது வசதியாக இருக்கும்?',
    invalidDay: 'இன்று முதல் அடுத்த மூன்று நாட்களில் ஒரு நாளைத் தேர்வு செய்யுங்கள். ஞாயிற்றுக்கிழமை டெலிவரி இல்லை.',
    expiredDay: 'அந்த டெலிவரி நாள் இப்போது கிடைக்காது.',
    proposeSlot: slot => `${slot} டெலிவரி செய்யலாம். உறுதிப்படுத்த “ஆம்” என்று பதிலளியுங்கள் அல்லது வேறு நேரத்தைத் தேர்வு செய்யுங்கள்.`,
    booked: slot => `மீண்டும் டெலிவரி ${slot} உறுதிசெய்யப்பட்டது.`,
    prepaid: 'ஆன்லைன் பணம் செலுத்தும் முறைக்கு மாறி Dellivery இணைப்பைக் கோர “ஆம்” என்று பதிலளியுங்கள்.',
    prepaidDone: 'பணம் செலுத்தும் இணைப்பு கோரப்பட்டுள்ளது. பணம் இன்னும் செலுத்தப்படவில்லை. Dellivery-யின் அதிகாரப்பூர்வ இணைப்பைப் பயன்படுத்துங்கள்.',
    prepaidCurrent: 'இந்த ஆர்டருக்குத் தொகை செலுத்துவதற்கான கோரிக்கை ஏற்கெனவே உள்ளது. Dellivery-யின் அதிகாரப்பூர்வ இணைப்பைப் பயன்படுத்துங்கள்.',
    rto: 'பொருளை விற்பனையாளருக்குத் திருப்பி அனுப்ப “ஆம்” என்று பதிலளியுங்கள்.',
    rtoDone: 'பொருளைத் திருப்பி அனுப்புவது போக்குவரத்து அமைப்பில் உறுதிசெய்யப்பட்டது. நன்றி.',
    noPromise: 'பணத்தைத் திருப்பித் தரவோ, தள்ளுபடி அல்லது இலவச டெலிவரி தரவோ முடியாது. மீண்டும் டெலிவரி செய்யலாமா அல்லது திருப்பி அனுப்பலாமா?',
    redirect: 'இந்த ஆர்டரின் டெலிவரிக்கு உதவ முடியும். வேறு நேரம் வேண்டுமா?',
    close: 'இந்த உரையாடலை இப்போது முடிக்கிறேன். உதவிக்கு Dellivery ஆதரவைத் தொடர்புகொள்ளுங்கள்.',
    optedOut: 'நீங்கள் செய்திகளை நிறுத்திவிட்டீர்கள். இனி உங்களுக்கு செய்தி அனுப்ப மாட்டோம்.',
    reminder: 'உங்கள் டெலிவரி குறித்து Dellivery நினைவூட்டல். உதவி வேண்டுமெனில் இங்கே பதிலளியுங்கள்.',
    handoff: 'Dellivery ஊழியர் இந்தக் கோரிக்கைக்கு உதவ முடியும்.',
    checking: 'நான் Dellivery ஆதரவிலிருந்து பேசுகிறேன். உங்கள் ஆர்டரைச் சரிபார்க்கிறேன்.',
    addressHelp: 'வீடு அல்லது குடியிருப்பு எண், அருகில் உள்ள அடையாள இடம் மற்றும் ஆறு இலக்க பின்கோடை அனுப்புங்கள்.',
    thanks: 'நன்றி.'
  }
};

export const dialogue = language => lines[language] ?? lines.en;

export function readIntent(raw) {
  const text = raw.normalize('NFKC').toLowerCase();
  if (/\b(?:refund|discount|free delivery|coupon|paise wapas)\b|छूट|रिफंड|मुफ़?्त डिलीवरी|पैसे वापस|தள்ளுபடி|இலவச டெலிவரி|பணத்தைத் திருப்பி/iu.test(text)) return 'noPromise';
  if (/\b(?:idiots?|go to hell|worst company|pagal|bekaar|dimaag mat khao|fuck\w*)\b|बेकार|பயனற்றவர்கள்/iu.test(text)) return 'close';
  if (/\b(?:never ordered|did(?:n['’]t| not) order|order hi nahi kiya|not my order|i did not buy)\b|ऑर्डर नहीं किया|ஆர்டர் செய்யவில்லை/iu.test(text)) return 'disputed';
  if (/\b(?:do not|don['’]t|never)\s+(?:return|cancel|send it back|switch)\b/iu.test(text)) return 'redirect';
  if (/\b(?:return it|send it back|cancel (?:it|this order|my order|karo)|refuse delivery|don['’]t want (?:it|this|the order)|not interested|nahi chahiye|wapas le jao)\b|नहीं चाहिए|वापस ले|रद्द कीजिए|வேண்டாம்|திருப்பி அனுப்ப|ரத்து செய்ய/iu.test(text)) return 'rto';
  if (/\b(?:prepaid|upi|(?:pay|payment)\s+(?:online|link)|online\s+(?:pay|payment)|pay by card)\b|ऑनलाइन\s+भुगतान|ஆன்லைனில்\s+செலுத்த/iu.test(text)) return 'prepaid';
  if (/\b(?:cricket score|match kaun|recommend a|accha phone|weather today|joke)\b|मैच कौन|மேட்ச் யார்/iu.test(text)) return 'redirect';
  return null;
}
