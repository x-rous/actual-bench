/**
 * Exact arithmetic for the assistant's `calculate` tool. Values are fractions of whole numbers, so 0.1 + 0.2 is 0.3 and a
 * division is rounded once, at the end. No `eval`: only numbers, + - * / ^ %, brackets and a few functions are understood.
 */
type Fraction = { n: bigint; d: bigint };

export class ArithmeticError extends Error {}

/** Enough for a monthly rate over a loan of 40 years. */
const DIGITS_MAX = 6_000, POWER_MAX = 1_200;
const HELP = "Use numbers, + - * / ^ %, brackets, and round, min, max or avg, such as max(120; 80)";
const [ZERO, ONE, TWO, TEN, HUNDRED] = [0, 1, 2, 10, 100].map(BigInt);

function make(n: bigint, d: bigint): Fraction {
  if (d === ZERO) throw new ArithmeticError("Division by zero");
  let [a, b] = [n < ZERO ? -n : n, d < ZERO ? -d : d];
  while (b) [a, b] = [b, a % b];
  const g = a || ONE;
  const sign = d < ZERO ? -ONE : ONE;
  const result = { n: (sign * n) / g, d: (sign * d) / g };
  if (result.n.toString().length > DIGITS_MAX || result.d.toString().length > DIGITS_MAX) throw new ArithmeticError("The calculation is too large");
  return result;
}

/** By whole numbers only: a root is not exact. What was reduced stays reduced, so nothing is left to divide out. */
function power(base: Fraction, exponent: Fraction): Fraction {
  if (exponent.d !== ONE) throw new ArithmeticError("Only whole powers can be worked out exactly, such as 1.03^10");
  const by = Number(exponent.n < ZERO ? -exponent.n : exponent.n);
  if (by > POWER_MAX) throw new ArithmeticError(`A power can be ${POWER_MAX} at most`);
  if (Math.max(base.n.toString().length, base.d.toString().length) * by > DIGITS_MAX * 2) throw new ArithmeticError("The calculation is too large");
  const raised = { n: base.n ** BigInt(by), d: base.d ** BigInt(by) };
  return exponent.n < ZERO ? make(raised.d, raised.n) : make(raised.n, raised.d);
}

const less = (a: Fraction, b: Fraction) => a.n * b.d < b.n * a.d;
const added = (a: Fraction, b: Fraction) => make(a.n * b.d + b.n * a.d, a.d * b.d);

/** Half away from zero, as `toText` does. */
function rounded(value: Fraction, places: Fraction): Fraction {
  if (places.d !== ONE || places.n < ZERO || places.n > TEN) throw new ArithmeticError("round takes a number and how many decimals, 0 to 10");
  const scale = TEN ** places.n, up = (value.n < ZERO ? -value.n : value.n) * scale * TWO + value.d, whole = up / (value.d * TWO);
  return make(value.n < ZERO ? -whole : whole, scale);
}

const FUNCTIONS: Record<string, (values: Fraction[]) => Fraction> = {
  round: (v) => { if (v.length > 2) throw new ArithmeticError("round takes a number and how many decimals"); return rounded(v[0], v[1] ?? { n: ZERO, d: ONE }); },
  min: (v) => v.reduce((a, b) => (less(b, a) ? b : a)), max: (v) => v.reduce((a, b) => (less(a, b) ? b : a)),
  avg: (v) => { const total = v.reduce(added); return make(total.n, total.d * BigInt(v.length)); },
};
FUNCTIONS.average = FUNCTIONS.avg;

function parseNumber(text: string): Fraction {
  const [whole, decimals = ""] = text.replaceAll(",", "").split(".");
  return make(BigInt(`${whole || "0"}${decimals}`), TEN ** BigInt(decimals.length));
}

/** The value rounded half away from zero to `places` decimals. */
function toText({ n, d }: Fraction, places: number): string {
  const scale = TEN ** BigInt(places);
  const negative = n < ZERO;
  const scaled = ((negative ? -n : n) * scale * TWO + d) / (d * TWO);
  const digits = scaled.toString().padStart(places + 1, "0");
  const whole = digits.slice(0, -places).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative && scaled !== ZERO ? "-" : ""}${whole}.${digits.slice(-places)}`;
}

/** The result to two decimals, and whether that is exact. */
export function calculate(expression: string): { value: string; rounded: boolean } {
  const tokens = expression.replace(/[×]/g, "*").replace(/[÷]/g, "/").replace(/[−–]/g, "-").match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+|[a-z]+|[-+*/^%(),;]|\S/gi) ?? [];
  let at = 0;
  let depth = 0;
  const peek = () => tokens[at];
  /** Where a value that is only a percentage ends: 200 + 3% is 206 to some and 200.03 to others, so it is asked for in another form. */
  let percentAt = -1;
  /** Where the numbers of a call inside another one stand: it has said itself what its commas mean. */
  const settled = new Set<number>();

  const call = (name: string): Fraction => {
    const work = Object.hasOwn(FUNCTIONS, name.toLowerCase()) ? FUNCTIONS[name.toLowerCase()] : null;
    if (!work || tokens[at++] !== "(") throw new ArithmeticError(`"${name}" is not understood. ${HELP}`);
    if (++depth > 50) throw new ArithmeticError("The calculation is too deeply nested");
    const start = at, values = [sum()];
    let commas = false, others = false;
    while (peek() === ";" || peek() === ",") { if (tokens[at++] === ";") others = true; else commas = true; values.push(sum()); }
    // max(100,200) can be two numbers or one: only a semicolon tells.
    if ((commas || !others) && tokens.slice(start, at).some((t, i) => t.length > 1 && t.includes(",") && !settled.has(start + i))) throw new ArithmeticError(`Separate the numbers in ${name} with a semicolon, such as ${name}(1,200; 800)`);
    if (tokens[at++] !== ")") throw new ArithmeticError("A bracket is not closed");
    for (let i = start; i < at; i += 1) settled.add(i);
    depth--;
    return work(values);
  };

  const atom = (): Fraction => {
    const token = tokens[at++];
    if (token === undefined) throw new ArithmeticError("The calculation is not complete");
    if (token === "(") {
      if (++depth > 50) throw new ArithmeticError("The calculation is too deeply nested");
      const value = sum();
      if (tokens[at++] !== ")") throw new ArithmeticError("A bracket is not closed");
      depth--;
      return value;
    }
    if (/^[\d.]/.test(token)) return parseNumber(token);
    if (/^[a-z]/i.test(token)) return call(token);
    throw new ArithmeticError(`"${token}" is not understood. ${HELP}`);
  };
  const factor = (): Fraction => {
    if (peek() === "-" || peek() === "+") {
      const sign = tokens[at++];
      if (++depth > 50) throw new ArithmeticError("The calculation is too deeply nested");
      const value = factor();
      depth--;
      return sign === "-" ? { n: -value.n, d: value.d } : value;
    }
    let value = atom();
    while (peek() === "%") { at++; value = make(value.n, value.d * HUNDRED); percentAt = at; }
    if (peek() !== "^") return value;
    at++;
    if (++depth > 50) throw new ArithmeticError("The calculation is too deeply nested");
    // As written by hand: -2^2 is -4, and 2^3^2 is 2^9.
    const result = power(value, factor());
    depth--;
    return result;
  };
  const product = (): Fraction => {
    let left = factor();
    while (peek() === "*" || peek() === "/") {
      const operator = tokens[at++];
      const right = factor();
      left = operator === "*" ? make(left.n * right.n, left.d * right.d) : make(left.n * right.d, left.d * right.n);
    }
    return left;
  };
  const sum = (): Fraction => {
    const single = (from: number) => percentAt === at && !tokens.slice(from, at).some((t) => t === "*" || t === "/");
    let from = at, left = product(), leftPercent = single(from);
    while (peek() === "+" || peek() === "-") {
      const operator = tokens[at++];
      from = at;
      const right = product(), rightPercent = single(from);
      // Of 1 both readings are the same: 1 + 3% is 1.03.
      if (rightPercent && !leftPercent && !(left.n === ONE && left.d === ONE)) throw new ArithmeticError("Say what the percentage is of: 200 * (1 + 3%), or 200 + 200 * 3%");
      leftPercent = leftPercent && rightPercent;
      left = make(operator === "+" ? left.n * right.d + right.n * left.d : left.n * right.d - right.n * left.d, left.d * right.d);
    }
    return left;
  };

  const result = sum();
  if (at < tokens.length) throw new ArithmeticError(`"${tokens[at]}" is not expected here`);
  if ((result.n / result.d).toString().length > 30) throw new ArithmeticError("The result is too large");
  return { value: toText(result, 2), rounded: (result.n * HUNDRED) % result.d !== ZERO };
}
