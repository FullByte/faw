(function attachPrimeTimestamp(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.PrimeTimestamp = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createPrimeTimestamp() {
  "use strict";

  function isPrime(value) {
    if (!Number.isSafeInteger(value) || value < 2) {
      return false;
    }

    if (value % 2 === 0) {
      return value === 2;
    }

    if (value % 3 === 0) {
      return value === 3;
    }

    const limit = Math.floor(Math.sqrt(value));

    for (let divisor = 5; divisor <= limit; divisor += 6) {
      if (value % divisor === 0 || value % (divisor + 2) === 0) {
        return false;
      }
    }

    return true;
  }

  function getNextPrime(timestamp) {
    if (!Number.isSafeInteger(timestamp)) {
      throw new TypeError("Timestamp muss eine sichere Ganzzahl sein.");
    }

    let candidate = Math.max(timestamp + 1, 2);

    while (candidate <= Number.MAX_SAFE_INTEGER) {
      if (isPrime(candidate)) {
        return candidate;
      }

      candidate += 1;
    }

    throw new RangeError("Es gibt keine weitere Primzahl im sicheren Ganzzahlbereich.");
  }

  return { isPrime, getNextPrime };
});
