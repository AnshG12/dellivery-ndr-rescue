const ist = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
});
const label = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long'
});
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const dateKey = value => value.toISOString().slice(0, 10);
const midnight = value => new Date(`${value}T00:00:00.000Z`);
const addDays = (today, n) => {
  const date = midnight(today);
  date.setUTCDate(date.getUTCDate() + n);
  return dateKey(date);
};

export const todayInIndia = now => ist.format(now);
const localSlots = {
  hinglish: { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' }
};
export const slotLabel = (date, slot, language = 'en') => {
  if (language === 'en') return `${label.format(midnight(date))} in the ${slot} (IST)`;
  const format = new Intl.DateTimeFormat(language === 'hinglish' ? 'en-IN' : `${language}-IN`, {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long'
  });
  return `${format.format(midnight(date))} ${localSlots[language]?.[slot] ?? slot} (IST)`;
};
export const validDate = (date, now) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return false;
  const day = midnight(date);
  const today = todayInIndia(now);
  return Number.isFinite(day.getTime()) && dateKey(day) === date
    && date >= today && date <= addDays(today, 3) && day.getUTCDay() !== 0;
};

export function availableDates(now) {
  const today = todayInIndia(now);
  return [0, 1, 2, 3].map(offset => addDays(today, offset)).filter(date => validDate(date, now));
}

export function readControl(raw) {
  const text = raw.normalize('NFKC').toLowerCase().trim();
  if (requestsOptOut(text)) {
    return { kind: 'stop' };
  }
  if (/^(?:yes(?:,?\s+(?:please|correct|that(?:'s| is) correct|book it|confirm))?|correct|confirm(?:ed| it| booking| address)?|book it|go ahead|ok(?:ay)?|sure|haan(?:,?\s+(?:sahi hai|bilkul))?|theek hai|(?:जी\s+)?हा[ँं](?:,?\s+(?:जी|सही है))?|ठीक है|ஆம்(?:,? சரி)?|சரி)[.!।\s]*$/u.test(text)) {
    return { kind: 'confirm' };
  }
  if (/^(?:no(?:,?\s+thanks)?|nahi|नहीं|இல்லை)[.!।\s]*$/u.test(text)) return { kind: 'decline' };
  if (/^(?:change(?: it| slot| address| selection)?|edit address|different slot|not correct|cancel (?:this|the) proposal)[.!\s]*$/.test(text)) {
    return { kind: 'change' };
  }
  return { kind: 'unclear' };
}

export function readTurn(raw, now) {
  const control = readControl(raw);
  if (control.kind !== 'unclear') return control;
  let text = raw.normalize('NFKC').toLowerCase().trim();
  const relativeWords = { 'நாளை மறுநாள்': 'parso', 'நாளை': 'kal', 'இன்று': 'aaj', 'परसों': 'parso', 'परसोंँ': 'parso', 'कल': 'kal', 'आज': 'aaj', 'காலை': 'morning', 'மதியம்': 'afternoon', 'மாலை': 'evening', 'सुबह': 'morning', 'दोपहर': 'afternoon', 'शाम': 'evening' };
  const scheduleClauses = clauses(text).map(part => part.replace(/நாளை\s+மறுநாள்|நாளை|இன்று|परसोंँ?|कल|आज|காலை|மதியம்|மாலை|सुबह|दोपहर|शाम/gu,
    word => ` ${relativeWords[word.replace(/\s+/g, ' ')]} `));
  const dayOrTime = /\b(?:tomorrow|today|kal|parso|aaj|morning|afternoon|evening|subah|dopahar|shaam|sham|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\d{4}-\d{2}-\d{2})\b/;
  const rejected = scheduleClauses.filter(part => dayOrTime.test(part) && (
    /\b(?:not|except|avoid|no|don't|do not|cannot|can't|won't)\s+(?:(?:be available|be home|come|deliver|send|take it|receive it|make it|available|home)(?:\s+it)?\s+)?(?:(?:on|in|the|this)\s+)*\b(?:today|tomorrow|kal|parso|aaj|morning|afternoon|evening|subah|dopahar|shaam|sham|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\d{4}-\d{2}-\d{2})\b/.test(part)
    || /\b(?:doesn't work|won't work|isn't possible)\b|\b(?:mat (?:aana|bhej)|nahi chalega)\b|मत\s+(?:आना|भेज)|नहीं\s+चलेगा|வர\s+வேண்டாம்|வராதீர்கள்/u.test(part)
    || /^\s*aaj\s+(?:நான்\s+)?வீட்டில்\s+(?:இல்லை|இருக்கவில்லை)\s*$/u.test(part)
  ));
  text = scheduleClauses.filter(part => !rejected.includes(part)).join(' ');

  const today = todayInIndia(now);
  const dates = [...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map(match => match[0]);
  const relative = /\b(day after(?: tomorrow)?|tomorrow|today|parso|kal|aaj)\b/g;
  const offsets = { 'day after tomorrow': 2, 'day after': 2, tomorrow: 1, today: 0, parso: 2, kal: 1, aaj: 0 };
  for (const match of text.matchAll(relative)) dates.push(addDays(today, offsets[match[0]]));
  const currentDay = midnight(today).getUTCDay();
  for (const day of text.matchAll(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g)) {
    dates.push(addDays(today, (weekdays.indexOf(day[0]) - currentDay + 7) % 7));
  }

  const slots = new Set([...text.matchAll(/\b(morning|afternoon|evening|subah|dopahar|shaam|sham)\b/g)]
    .map(match => ({ subah: 'morning', dopahar: 'afternoon', shaam: 'evening', sham: 'evening' })[match[0]] ?? match[0]));
  for (const match of text.matchAll(/\b(1[0-2]|[1-9])(?::[0-5]\d)?\s*(am|pm)\b/g)) {
    const hour = Number(match[1]) % 12 + (match[2] === 'pm' ? 12 : 0);
    if (hour >= 8 && hour <= 21) slots.add(hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening');
  }
  const distinctDays = [...new Set(dates)];
  const date = distinctDays.length === 1 ? distinctDays[0] : undefined;
  const slot = slots.size === 1 ? [...slots][0] : undefined;
  if (distinctDays.length > 1 || slots.size > 1 || (rejected.length && !date && !slot)) {
    return { kind: 'clarify_slot', date, slot };
  }
  return date || slot ? { kind: 'slot', date, slot } : { kind: 'unclear' };
}
import { clauses, requestsOptOut } from './intent.mjs';
