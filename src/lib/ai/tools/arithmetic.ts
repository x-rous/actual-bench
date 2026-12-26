/**
 * Exact arithmetic for the assistant's `calculate` tool. Values are fractions of whole numbers, so 0.1 + 0.2 is 0.3 and a
 * division is rounded once, at the end. No `eval`: only numbers, + - * / and brackets are understood.
 */
type Fraction = { n: bigint; d: bigint };

export class ArithmeticError extends Error {}

const DIGITS_MAX = 400;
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
  const tokens = expression.replace(/[×]/g, "*").replace(/[÷]/g, "/").replace(/[−–]/g, "-").match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+|[-+*/()]|\S/g) ?? [];
  let at = 0;
  let depth = 0;
  const peek = () => tokens[at];

  const factor = (): Fraction => {
    const token = tokens[at++];
    if (token === undefined) throw new ArithmeticError("The calculation is not complete");
    if (token === "-" || token === "+") {
      if (++depth > 50) throw new ArithmeticError("The calculation is too deeply nested");
      const value = factor();
      depth--;
      return token === "-" ? { n: -value.n, d: value.d } : value;
    }
    if (token === "(") {
      if (++depth > 50) throw new ArithmeticError("The calculation is too deeply nested");
      const value = sum();
      if (tokens[at++] !== ")") throw new ArithmeticError("A bracket is not closed");
      depth--;
      return value;
    }
    if (/^[\d.]/.test(token)) return parseNumber(token);
    throw new ArithmeticError(`"${token}" is not understood. Use numbers, + - * / and brackets only`);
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
    let left = product();
    while (peek() === "+" || peek() === "-") {
      const operator = tokens[at++];
      const right = product();
      left = make(operator === "+" ? left.n * right.d + right.n * left.d : left.n * right.d - right.n * left.d, left.d * right.d);
    }
    return left;
  };

  const result = sum();
  if (at < tokens.length) throw new ArithmeticError(`"${tokens[at]}" is not expected here`);
  return { value: toText(result, 2), rounded: (result.n * HUNDRED) % result.d !== ZERO };
}
