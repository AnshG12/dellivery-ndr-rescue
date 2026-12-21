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
export const slotLabel = (date, slot) => `${label.format(midnight(date))} in the ${slot} (IST)`;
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

export function readTurn(raw, now) {
  const text = raw.normalize('NFKC').toLowerCase().trim();
  if (/^stop[.!\s]*$/.test(text) || /^(?:please )?(?:unsubscribe|stop (?:messaging|contacting) me)[.!\s]*$/.test(text)) {
    return { kind: 'stop' };
  }
  if (/^(?:yes(?:,? (?:please|correct|that(?:'s| is) correct|book it|confirm))?|correct|confirm(?:ed| it| booking| address)?|book it|go ahead|ok(?:ay)?|sure|haan(?:,? sahi hai)?|हाँ(?:,? सही है)?|ஆம்(?:,? சரி)?)[.!।\s]*$/u.test(text)) {
    return { kind: 'confirm' };
  }
  if (/^(?:no|no thanks|change(?: it| slot| address)?|edit address|different slot|not correct|cancel (?:this|the) proposal)[.!\s]*$/.test(text)) {
    return { kind: 'change' };
  }

  const today = todayInIndia(now);
  const dates = [...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map(match => match[0]);
  const relative = /\b(day after tomorrow|tomorrow|today|parso|kal|aaj)\b/g;
  const offsets = { 'day after tomorrow': 2, tomorrow: 1, today: 0, parso: 2, kal: 1, aaj: 0 };
  for (const match of text.matchAll(relative)) dates.push(addDays(today, offsets[match[0]]));
  const currentDay = midnight(today).getUTCDay();
  for (const day of text.matchAll(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g)) {
    dates.push(addDays(today, (weekdays.indexOf(day[0]) - currentDay + 7) % 7));
  }

  const slots = new Set([...text.matchAll(/\b(morning|afternoon|evening|subah|dopahar|shaam|sham)\b/g)]
    .map(match => ({ subah: 'morning', dopahar: 'afternoon', shaam: 'evening', sham: 'evening' })[match[0]] ?? match[0]));
  const distinctDays = [...new Set(dates)];
  if (distinctDays.length > 1 || slots.size > 1 || /\b(?:not|except|avoid|don['’]t|never)\b/.test(text) || /\bno\s+(?:delivery|morning|afternoon|evening)\b/.test(text)) {
    return { kind: 'unclear' };
  }
  const date = distinctDays[0];
  const slot = [...slots][0];
  return date || slot ? { kind: 'slot', date, slot } : { kind: 'unclear' };
}
