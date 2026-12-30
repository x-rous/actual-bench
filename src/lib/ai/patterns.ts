/**
 * Finds what repeats in payments, and what looks wrong in them: subscriptions and bills, payments made twice, and amounts far above
 * what a payee usually gets. Only arithmetic on dates and amounts, so the same payments always give the same answer.
 */

export type Payment = { id: string; date: string; /** Paid, in hundredths, positive. */ minor: number; payeeId: string; payee: string; account: string };

const DAY = 86_400_000;
const dayOf = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const dateOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const median = (values: readonly number[]) => { const v = [...values].sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2); };

function byPayee(payments: readonly Payment[]): Payment[][] {
  const groups = new Map<string, Payment[]>();
  for (const p of payments) groups.set(p.payeeId, [...(groups.get(p.payeeId) ?? []), p]);
  return [...groups.values()].map((g) => g.sort((a, b) => a.date.localeCompare(b.date)));
}

const RHYTHMS = [
  { every: "week", from: 6, to: 8, days: 7, perYear: 52, least: 6, spread: 1.1 }, { every: "2 weeks", from: 13, to: 15, days: 14, perYear: 26, least: 5, spread: 1.1 },
  { every: "month", from: 26, to: 35, days: 30.4, perYear: 12, least: 3, spread: 1.6 }, { every: "3 months", from: 84, to: 98, days: 91.3, perYear: 4, least: 3, spread: 1.6 },
  { every: "6 months", from: 172, to: 192, days: 182.6, perYear: 2, least: 2, spread: 1.4 }, { every: "year", from: 350, to: 380, days: 365.25, perYear: 1, least: 2, spread: 1.4 },
] as const;

export type Repeated = {
  payeeId: string; payee: string; account: string; every: (typeof RHYTHMS)[number]["every"]; times: number; lastDate: string; lastMinor: number; yearMinor: number;
  /** What the year is taken from: a price that stays, what the payments of one year came to, or the average where there are not enough for a year. */
  yearFrom: "price" | "year" | "average";
  /** About when the next one comes; null when it seems to have ended. */
  nextDate: string | null;
  /** The amount had been the same each time, and then changed. */
  changed: { fromMinor: number; date: string } | null;
};

/**
 * What it costs a year. A price holds until it changes, so the last one counts. A bill that differs nearly every time has no price: one
 * high bill would make the whole year dear, so then the payments of the last year count. They are counted, not taken from the last 365
 * days, in which a bill that comes a few days early or late is there 11 or 13 times.
 */
function yearOf(amounts: readonly number[], perYear: number): Pick<Repeated, "yearMinor" | "yearFrom"> {
  const changes = amounts.filter((a, i) => i > 0 && a !== amounts[i - 1]).length;
  if (changes <= Math.max(1, Math.floor((amounts.length - 1) / 3))) return { yearMinor: amounts[amounts.length - 1] * perYear, yearFrom: "price" };
  const year = amounts.slice(-perYear), total = year.reduce((a, b) => a + b, 0);
  return year.length === perYear ? { yearMinor: total, yearFrom: "year" } : { yearMinor: Math.round((total / year.length) * perYear), yearFrom: "average" };
}

/** Payments to one payee that belong together: each about as large as the one before it. A shop can hold a subscription among its purchases. */
function streams(payments: readonly Payment[]): Payment[][] {
  const found: Payment[][] = [];
  for (const p of payments) {
    const near = found.filter((s) => { const last = s[s.length - 1].minor; return Math.max(last, p.minor) <= Math.min(last, p.minor) * 1.35; });
    const best = near.sort((a, b) => Math.abs(a[a.length - 1].minor - p.minor) - Math.abs(b[b.length - 1].minor - p.minor))[0];
    if (best) best.push(p); else found.push([p]);
  }
  return found;
}

/** Days a payment may be late before it is missed: what its rhythm allows from one time to the next. */
const lateOf = (rhythm: (typeof RHYTHMS)[number]) => rhythm.to - rhythm.days;

function rhythmOf(stream: readonly Payment[], now: number): Repeated | null {
  const gaps = stream.slice(1).map((p, i) => dayOf(p.date) - dayOf(stream[i].date));
  if (!gaps.length) return null;
  const usual = median(gaps), rhythm = RHYTHMS.find((r) => usual >= r.from && usual <= r.to);
  if (!rhythm || stream.length < rhythm.least) return null;
  const amounts = stream.map((p) => p.minor), regular = gaps.filter((g) => g >= rhythm.from && g <= rhythm.to).length;
  if (regular < gaps.length * 0.75 || Math.max(...amounts) > Math.min(...amounts) * rhythm.spread) return null;
  const last = stream[stream.length - 1], ended = now - dayOf(last.date) > rhythm.days * 1.5;
  // The last amount has to follow at least two equal ones: a bill that differs each time did not go up.
  const at = amounts.findLastIndex((a) => a !== last.minor), changed = at >= 1 && amounts[at - 1] === amounts[at] ? { fromMinor: amounts[at], date: stream[at + 1].date } : null;
  return { payeeId: last.payeeId, payee: last.payee, account: last.account, every: rhythm.every, times: stream.length, lastDate: last.date, lastMinor: last.minor, ...yearOf(amounts, rhythm.perYear), nextDate: ended ? null : dateOf(Math.round(dayOf(last.date) + rhythm.days)), changed };
}

/** Bills and subscriptions, found by their rhythm. The dearest in a year first. */
export function repeatedPayments(payments: readonly Payment[], today: string): Repeated[] {
  // In a budget that was not kept up lately nothing has ended: it is only not written down yet.
  const newest = payments.reduce((a, p) => (p.date > a ? p.date : a), "");
  return withRhythm(payments, dayOf(newest && newest < today ? newest : today)).map((f) => f.found).sort((a, b) => b.yearMinor - a.yearMinor || a.payee.localeCompare(b.payee));
}

type WithRhythm = { found: Repeated; stream: readonly Payment[] };

function withRhythm(payments: readonly Payment[], now: number): WithRhythm[] {
  const out: WithRhythm[] = [];
  for (const group of byPayee(payments)) {
    // When all a payee gets comes in one rhythm it is one bill, also when it jumps from one time to the next.
    const whole = group.length > 2 ? rhythmOf(group, now) : null;
    if (whole) { out.push({ found: whole, stream: group }); continue; }
    for (const stream of streams(group)) {
      const rhythm = rhythmOf(stream, now);
      // Twice is little to go by: then it has to be most of what this payee gets, or two purchases a year apart pass for a subscription.
      const found = rhythm && (stream.length > 2 || stream.length * 2 > group.length) ? rhythm : null;
      if (found) { out.push({ found, stream }); continue; }
      // Purchases of about the same size can hide one: then only what is exactly equal counts.
      for (const amount of new Set(stream.map((p) => p.minor))) { const same = stream.filter((p) => p.minor === amount), one = same.length >= 3 ? rhythmOf(same, now) : null; if (one) out.push({ found: one, stream: same }); }
    }
  }
  return out;
}

/** The one nearest to a day, of the payments within so many days of it. */
export function nearest(payments: readonly Payment[], date: string, within: number): Payment | null {
  const off = (p: Payment) => Math.abs(dayOf(p.date) - dayOf(date));
  return payments.filter((p) => off(p) <= within).sort((a, b) => off(a) - off(b))[0] ?? null;
}

export type Missed = Repeated & { /** About when it should have come. */ dates: string[]; /** Something else with this payee around the first of these days. */ instead: Payment | null; /** So many did not come at the end that it is over. `dates` then holds only what was missed before that. */ stopped: boolean };

/** As many missed in a row at the end mean that it has stopped. One or two may be a bill that failed or an income that is late. */
const STOPPED_AFTER = 3;

/**
 * What came in a rhythm and then did not, between two days. `upTo` is the last day that is known about: a day after it, or one so
 * short before it that the payment may only be late, is not missed. `known` are days that are accounted for in another way.
 */
export function missedPayments(payments: readonly Payment[], from: string, to: string, upTo: string, known: (payeeId: string, date: string) => boolean = () => false): Missed[] {
  const now = dayOf(upTo);
  return withRhythm(payments, now).flatMap(({ found, stream }): Missed[] => {
    const rhythm = RHYTHMS.find((r) => r.every === found.every)!, late = lateOf(rhythm), dates: string[] = [], atEnd: string[] = [];
    stream.forEach((p, i) => {
      const last = dayOf(p.date), next = stream[i + 1] ? dayOf(stream[i + 1].date) : null;
      const times = next === null ? Infinity : next - last > rhythm.to ? Math.round((next - last) / rhythm.days) - 1 : 0;
      for (let n = 1; n <= times; n++) { const day = Math.round(last + n * rhythm.days); if (now - day <= late) break; (next === null ? atEnd : dates).push(dateOf(day)); }
    });
    const asked = (d: string) => d >= from && d <= to && !known(found.payeeId, d), stopped = atEnd.length >= STOPPED_AFTER, ending = atEnd.filter(asked);
    const missed = [...dates.filter(asked), ...(stopped ? [] : ending)], own = new Set(stream.map((p) => p.id));
    return missed.length || (stopped && ending.length) ? [{ ...found, dates: missed, stopped, instead: !missed.length ? null : nearest(payments.filter((p) => p.payeeId === found.payeeId && !own.has(p.id)), missed[0], Math.ceil(late) + 3) }] : [];
  }).sort((a, b) => b.lastMinor - a.lastMinor || a.payee.localeCompare(b.payee));
}

export type Double = { first: Payment; second: Payment };

const TWICE_WITHIN = 3;

/** The same amount to the same payee within a few days. Somebody who pays the same fare every day has a habit, not a mistake, and is left out. */
export function doublePayments(payments: readonly Payment[], from: string): Double[] {
  const out: Double[] = [];
  for (const group of byPayee(payments)) {
    const same = new Map<number, Payment[]>();
    for (const p of group) same.set(p.minor, [...(same.get(p.minor) ?? []), p]);
    for (const list of same.values()) {
      const pairs = list.slice(1).flatMap((second, i) => (dayOf(second.date) - dayOf(list[i].date) <= TWICE_WITHIN ? [{ first: list[i], second }] : []));
      if (pairs.length <= 2) out.push(...pairs.filter((p) => p.second.date >= from));
    }
  }
  return out.sort((a, b) => b.second.minor - a.second.minor);
}

export type Unusual = { payment: Payment; usualMinor: number };

/** A payment at least three times what this payee usually gets, and not a small one. `floor` is the least worth pointing out. */
export function unusualPayments(payments: readonly Payment[], from: string, floor: number): Unusual[] {
  return byPayee(payments).flatMap((group) => group.flatMap((payment, i) => {
    if (payment.date < from || payment.minor < floor || i < 4) return [];
    const usualMinor = median(group.slice(0, i).map((p) => p.minor));
    return payment.minor >= usualMinor * 3 ? [{ payment, usualMinor }] : [];
  })).sort((a, b) => b.payment.minor - a.payment.minor);
}
