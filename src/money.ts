/**
 * The currencies Orboni prices in, with the decimals of each: an amount goes
 * to Orboni in the currency's smallest unit (cents; whole yen, won, krónur,
 * pesos and dong).
 *
 * Vendure keeps every amount as an integer of hundredths, whatever the
 * currency: $24.90 is 2490 and ¥1500 is 150000. So a two-decimal currency
 * goes as it is, and a zero-decimal one is divided by 100.
 */
export const DECIMALS: Readonly<Record<string, number>> = {
    usd: 2, eur: 2, gbp: 2, chf: 2, pln: 2, czk: 2, huf: 2, ron: 2, dkk: 2,
    sek: 2, nok: 2, isk: 0, try: 2, jpy: 0, krw: 0, cny: 2, hkd: 2, sgd: 2,
    inr: 2, idr: 2, myr: 2, php: 2, thb: 2, ils: 2, aud: 2, nzd: 2, cad: 2,
    mxn: 2, brl: 2, zar: 2, uah: 2, ars: 2, clp: 0, aed: 2, sar: 2, twd: 2,
    vnd: 0,
};

export function supports(currency: string): boolean {
    return Object.hasOwn(DECIMALS, currency.toLowerCase());
}

/** A Vendure amount (hundredths) in Orboni's smallest unit: 2490 → 2490 cents, 150000 → 1500 yen. */
export function toOrboni(amount: number, currency: string): number {
    if (!Number.isInteger(amount) || amount < 0) {
        throw new RangeError(`Not an amount: ${amount}`);
    }
    const decimals = DECIMALS[currency.toLowerCase()] ?? 2;

    return decimals === 2 ? amount : Math.round(amount / 10 ** (2 - decimals));
}

/** Orboni's smallest unit back in Vendure's hundredths: 1500 yen → 150000. */
export function fromOrboni(minor: number, currency: string): number {
    const decimals = DECIMALS[currency.toLowerCase()] ?? 2;

    return minor * 10 ** (2 - decimals);
}
