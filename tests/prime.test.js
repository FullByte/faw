const test = require("node:test");
const assert = require("node:assert/strict");
const { isPrime, getNextPrime } = require("../prime.js");

test("weist ungültige und kleine Werte korrekt zurück", () => {
  const expected = new Map([
    [-7, false], [-1, false], [0, false], [1, false], [2, true],
    [3, true], [4, false], [5, true], [6, false], [7, true],
    [9, false], [25, false], [29, true],
  ]);

  for (const [value, result] of expected) {
    assert.equal(isPrime(value), result, `isPrime(${value})`);
  }
});

test("erkennt Primzahlen und zusammengesetzte Unix-Timestamps", () => {
  assert.equal(isPrime(1_000_000_007), true);
  assert.equal(isPrime(1_000_000_008), false);
  assert.equal(isPrime(2_147_483_647), true);
  assert.equal(isPrime(4_294_967_291), true);
  assert.equal(isPrime(4_294_967_295), false);
});

test("weist Quadrate und Vielfache kleiner Primzahlen zurück", () => {
  assert.equal(isPrime(49), false);
  assert.equal(isPrime(121), false);
  assert.equal(isPrime(1_000_003 * 1_000_003), false);
  assert.equal(isPrime(2_147_483_647 * 3), false);
});

test("akzeptiert nur sichere Ganzzahlen", () => {
  assert.equal(isPrime(2.5), false);
  assert.equal(isPrime(Number.NaN), false);
  assert.equal(isPrime(Number.POSITIVE_INFINITY), false);
  assert.equal(isPrime(Number.MAX_SAFE_INTEGER + 1), false);
  assert.equal(isPrime("17"), false);
});

test("findet die strikt nächste Primzahl nach kleinen und negativen Timestamps", () => {
  const expected = new Map([
    [-10, 2], [-1, 2], [0, 2], [1, 2], [2, 3], [3, 5], [4, 5],
    [13, 17], [14, 17], [24, 29], [90, 97], [100, 101],
  ]);

  for (const [timestamp, prime] of expected) {
    assert.equal(getNextPrime(timestamp), prime, `getNextPrime(${timestamp})`);
  }
});

test("findet die strikt nächste Primzahl nach Unix-Timestamps", () => {
  assert.equal(getNextPrime(1_000_000_007), 1_000_000_009);
  assert.equal(getNextPrime(1_000_000_008), 1_000_000_009);
  assert.equal(getNextPrime(2_147_483_647), 2_147_483_659);
  assert.equal(getNextPrime(4_294_967_291), 4_294_967_311);
});

test("liefert stets eine echte Primzahl echt über dem Timestamp ohne Lücke", () => {
  for (let timestamp = -5; timestamp < 500; timestamp += 1) {
    const next = getNextPrime(timestamp);

    assert.ok(next > timestamp, `${next} muss über ${timestamp} liegen`);
    assert.equal(isPrime(next), true, `${next} muss prim sein`);

    for (let candidate = timestamp + 1; candidate < next; candidate += 1) {
      assert.equal(isPrime(candidate), false, `${candidate} darf nicht übersprungen werden`);
    }
  }
});

test("validiert den Timestamp wie isPrime und wirft bei ungültigen Werten", () => {
  const invalid = [
    2.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
    "17", null, undefined, Number.MAX_SAFE_INTEGER + 1,
  ];

  for (const value of invalid) {
    assert.throws(() => getNextPrime(value), TypeError, `getNextPrime(${value})`);
  }
});

test("wirft am oberen Ende des sicheren Ganzzahlbereichs einen RangeError", () => {
  assert.throws(() => getNextPrime(Number.MAX_SAFE_INTEGER), RangeError);
});
