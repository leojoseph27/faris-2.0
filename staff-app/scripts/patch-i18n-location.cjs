const fs = require("fs");
let s = fs.readFileSync("lib/i18n.ts", "utf8");

const blocks = {
  en: {
    anchor: '  locationError: "Could not read your location. Allow location access and try again.",',
    keys: {
      locTitle: "Location needed",
      locExplain: "We use your location to record where each task starts and ends.",
      locNote: "Location is only checked when a task starts or ends.",
      locContinue: "Continue & Enable Location",
      locLocating: "Getting your location…",
      locDeniedTitle: "Location is blocked",
      locDeniedBody: "Location permission is turned off for this site. Enable it in your browser settings, then tap Retry.",
      locErrorTitle: "Location unavailable",
      locErrorBody: "We could not get your location. Move to an open area or check your signal and try again.",
      locUnsupportedTitle: "Location not supported",
      locUnsupportedBody: "This browser or connection does not allow location access. Please use a supported browser over HTTPS.",
      locRetry: "Retry",
    },
  },
  ml: {
    anchor: '  locationError: "ലൊക്കേഷൻ ലഭ്യമാക്കാൻ കഴിഞ്ഞില്ല. ലൊക്കേഷൻ അനുമതി നൽകി വീണ്ടും ശ്രമിക്കുക.",',
    keys: {
      locTitle: "ലൊക്കേഷൻ ആവശ്യമാണ്",
      locExplain: "ഓരോ ജോലിയും എവിടെ ആരംഭിക്കുകയും അവസാനിപ്പിക്കുകയും ചെയ്യുന്നു എന്ന് രേഖപ്പെടുത്താൻ ഞങ്ങൾ ലൊക്കേഷൻ ഉപയോഗിക്കുന്നു.",
      locNote: "ജോലി ആരംഭിക്കുമ്പോഴും അവസാനിപ്പിക്കുമ്പോഴും മാത്രമേ ലൊക്കേഷൻ പരിശോധിക്കൂ.",
      locContinue: "തുടരുക & ലൊക്കേഷൻ പ്രവർത്തനക്ഷമമാക്കുക",
      locLocating: "ലൊക്കേഷൻ സ്ഥിരീകരിക്കുന്നു…",
      locDeniedTitle: "ലൊക്കേഷൻ തടഞ്ഞിരിക്കുന്നു",
      locDeniedBody: "ഈ സൈറ്റിന് ലൊക്കേഷൻ അനുമതി ഓഫാണ്. ബ്രൗസർ ക്രമീകരണങ്ങളിൽ പ്രവർത്തനക്ഷമമാക്കി വീണ്ടും ശ്രമിക്കുക.",
      locErrorTitle: "ലൊക്കേഷൻ ലഭ്യമല്ല",
      locErrorBody: "നിങ്ങളുടെ ലൊക്കേഷൻ ലഭ്യമാക്കാൻ കഴിഞ്ഞില്ല. തുറന്ന സ്ഥലത്തേക്ക് പോയി വീണ്ടും ശ്രമിക്കുക.",
      locUnsupportedTitle: "ലൊക്കേഷൻ പിന്തുണയ്ക്കുന്നില്ല",
      locUnsupportedBody: "ഈ ബ്രൗസർ അല്ലെങ്കിൽ കണക്ഷൻ ലൊക്കേഷൻ ആക്സസ് അനുവദിക്കുന്നില്ല. HTTPS വഴി പിന്തുണയ്ക്കുന്ന ബ്രൗസർ ഉപയോഗിക്കുക.",
      locRetry: "വീണ്ടും ശ്രമിക്കുക",
    },
  },
  hi: {
    anchor: '  locationError: "आपकी लोकेशन नहीं मिल सकी। लोकेशन की अनुमति दें और पुनः प्रयास करें।",',
    keys: {
      locTitle: "लोकेशन आवश्यक है",
      locExplain: "हम आपकी लोकेशन से रिकॉर्ड करते हैं कि हर कार्य कहाँ शुरू और समाप्त होता है।",
      locNote: "लोकेशन केवल कार्य शुरू या समाप्त होने पर जाँची जाती है।",
      locContinue: "जारी रखें और लोकेशन चालू करें",
      locLocating: "आपकी लोकेशन ली जा रही है…",
      locDeniedTitle: "लोकेशन ब्लॉक है",
      locDeniedBody: "इस साइट के लिए लोकेशन अनुमति बंद है। ब्राउज़र सेटिंग्स में चालू करें, फिर पुनः प्रयास करें।",
      locErrorTitle: "लोकेशन उपलब्ध नहीं",
      locErrorBody: "हमें आपकी लोकेशन नहीं मिली। खुले स्थान पर जाएँ या सिग्नल जाँचें और पुनः प्रयास करें।",
      locUnsupportedTitle: "लोकेशन समर्थित नहीं",
      locUnsupportedBody: "यह ब्राउज़र या कनेक्शन लोकेशन एक्सेस की अनुमति नहीं देता। कृपया HTTPS पर समर्थित ब्राउज़र उपयोग करें।",
      locRetry: "पुनः प्रयास करें",
    },
  },
  ta: {
    anchor: '  locationError: "உங்கள் இருப்பிடத்தை அறிய முடியவில்லை. இருப்பிட அனுமதி வழங்கி மீண்டும் முயற்சிக்கவும்.",',
    keys: {
      locTitle: "இருப்பிடம் தேவை",
      locExplain: "ஒவ்வொரு பணியும் எங்கு தொடங்கி முடிகிறது என்பதை பதிவு செய்ய உங்கள் இருப்பிடத்தைப் பயன்படுத்துகிறோம்.",
      locNote: "பணி தொடங்கும்போது அல்லது முடியும்போது மட்டுமே இருப்பிடம் சரிபார்க்கப்படும்.",
      locContinue: "தொடரவும் & இருப்பிடத்தை இயக்கவும்",
      locLocating: "உங்கள் இருப்பிடம் எடுக்கப்படுகிறது…",
      locDeniedTitle: "இருப்பிடம் தடுக்கப்பட்டுள்ளது",
      locDeniedBody: "இந்த தளத்திற்கு இருப்பிட அனுமதி முடக்கப்பட்டுள்ளது. உலாவி அமைப்புகளில் இயக்கி, மீண்டும் முயற்சிக்கவும்.",
      locErrorTitle: "இருப்பிடம் கிடைக்கவில்லை",
      locErrorBody: "உங்கள் இருப்பிடத்தைப் பெற முடியவில்லை. திறந்த இடத்திற்குச் சென்று மீண்டும் முயற்சிக்கவும்.",
      locUnsupportedTitle: "இருப்பிடம் ஆதரிக்கப்படவில்லை",
      locUnsupportedBody: "இந்த உலாவி அல்லது இணைப்பு இருப்பிட அணுகலை அனுமதிக்கவில்லை. HTTPS வழியாக ஆதரிக்கும் உலாவியைப் பயன்படுத்தவும்.",
      locRetry: "மீண்டும் முயற்சிக்கவும்",
    },
  },
  ar: {
    anchor: '  locationError: "تعذّر تحديد موقعك. اسمح بالوصول إلى الموقع وحاول مرة أخرى.",',
    keys: {
      locTitle: "الموقع مطلوب",
      locExplain: "نستخدم موقعك لتسجيل مكان بدء كل مهمة وانتهائها.",
      locNote: "يتم التحقق من الموقع فقط عند بدء مهمة أو إنهائها.",
      locContinue: "متابعة وتفعيل الموقع",
      locLocating: "جارٍ تحديد موقعك…",
      locDeniedTitle: "الموقع محجوب",
      locDeniedBody: "إذن الموقع متوقف لهذا الموقع الإلكتروني. فعّله في إعدادات المتصفح ثم اضغط إعادة المحاولة.",
      locErrorTitle: "الموقع غير متاح",
      locErrorBody: "لم نتمكن من تحديد موقعك. انتقل إلى مكان مفتوح أو تحقق من الإشارة وحاول مرة أخرى.",
      locUnsupportedTitle: "الموقع غير مدعوم",
      locUnsupportedBody: "هذا المتصفح أو الاتصال لا يسمح بالوصول إلى الموقع. يرجى استخدام متصفح مدعوم عبر HTTPS.",
      locRetry: "إعادة المحاولة",
    },
  },
  te: {
    anchor: '  locationError: "మీ స్థానం చదవడం సాధ్యం కాలేదు. లొకేషన్ అనుమతి ఇచ్చి మళ్లీ ప్రయత్నించండి.",',
    keys: {
      locTitle: "స్థానం అవసరం",
      locExplain: "ప్రతి పని ఎక్కడ ప్రారంభమవుతుంది మరియు ముగుస్తుందో నమోదు చేయడానికి మేము మీ స్థానాన్ని ఉపయోగిస్తాము.",
      locNote: "పని ప్రారంభమైనప్పుడు లేదా ముగిసినప్పుడు మాత్రమే స్థానం తనిఖీ చేయబడుతుంది.",
      locContinue: "కొనసాగించు & స్థానాన్ని ప్రారంభించు",
      locLocating: "మీ స్థానం తీసుకుంటున్నాము…",
      locDeniedTitle: "స్థానం నిరోధించబడింది",
      locDeniedBody: "ఈ సైట్‌కు స్థాన అనుమతి ఆఫ్ చేయబడింది. బ్రౌజర్ సెట్టింగ్‌లలో ప్రారంభించి, మళ్లీ ప్రయత్నించండి.",
      locErrorTitle: "స్థానం అందుబాటులో లేదు",
      locErrorBody: "మీ స్థానాన్ని పొందడం సాధ్యం కాలేదు. బహిరంగ ప్రదేశానికి వెళ్లి మళ్లీ ప్రయత్నించండి.",
      locUnsupportedTitle: "స్థానం మద్దతు లేదు",
      locUnsupportedBody: "ఈ బ్రౌజర్ లేదా కనెక్షన్ స్థాన యాక్సెస్‌ను అనుమతించదు. దయచేసి HTTPS ద్వారా మద్దతు ఉన్న బ్రౌజర్ ఉపయోగించండి.",
      locRetry: "మళ్లీ ప్రయత్నించండి",
    },
  },
};

let inserted = 0;
for (const [lang, { anchor, keys }] of Object.entries(blocks)) {
  if (s.includes(Object.values(keys)[1])) { console.log(lang, "already present, skipped"); continue; }
  if (!s.includes(anchor)) {
    console.error("anchor missing for", lang);
    continue;
  }
  const lines = Object.entries(keys)
    .map(([k, v]) => `  ${k}: "${v}",`)
    .join("\n");
  s = s.replace(anchor, anchor + "\n" + lines);
  inserted++;
}
// TKey union entries
s = s.replace(
  '| "locationError"',
  `| "locationError"
  | "locTitle"
  | "locExplain"
  | "locNote"
  | "locContinue"
  | "locLocating"
  | "locDeniedTitle"
  | "locDeniedBody"
  | "locErrorTitle"
  | "locErrorBody"
  | "locUnsupportedTitle"
  | "locUnsupportedBody"
  | "locRetry"`,
);
fs.writeFileSync("lib/i18n.ts", s);
console.log("inserted for", inserted, "languages");
