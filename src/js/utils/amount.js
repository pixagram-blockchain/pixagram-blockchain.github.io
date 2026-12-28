// How far from its own digits a double can end up after a few operations, as a
// share of it.
const NOISE = Math.pow(2, -50);

/**
 * An amount rounded down to the `decimals` of its asset; 0 for whatever is not
 * a positive number. Down, because the nearest one could pass the balance:
 * 9.278 must not become 9.28.
 *
 * One that has no more decimals than that stays as it is, which takes care:
 * 257.4 * 1e6 is 257399999.99999997, and rounded down that is no longer the
 * 257.4 that was typed.
 *
 * This file imports nothing: worker/test/amount.test.js runs it as it is.
 *
 * @param {number|string} value
 * @param {number} decimals
 * @returns {number}
 */
export const floorTo = (value, decimals) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const f = Math.pow(10, decimals);
    const units = n * f;
    const nearest = Math.round(units);
    return (Math.abs(units - nearest) <= Math.max(1e-9, nearest * NOISE) ? nearest : Math.floor(units)) / f;
};
