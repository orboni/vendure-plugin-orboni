/**
 * How an Orboni checkout session reads in Vendure's terms. Kept apart from
 * the service so it is tested without Vendure.
 *
 * A session is `open`, `complete` or `expired`; its money is `unpaid`,
 * `processing` (seen on the chain, not final), `partially_paid` (final but
 * short), `held` (for the merchant to review in Orboni) or `paid` (final:
 * only with `complete`).
 */
export interface SessionState {
    status: 'open' | 'complete' | 'expired';
    payment_status: 'unpaid' | 'processing' | 'partially_paid' | 'paid' | 'held';
}

/**
 * - paid: `Settled` — the order is paid;
 * - on its way, or held for review: `Authorized` — the order is placed and
 *   waits for its payment, which is settled once Orboni says it is paid;
 * - anything else: nothing to record yet (`null`).
 */
export function paymentState(session: SessionState): 'Settled' | 'Authorized' | null {
    if (session.status === 'complete' && session.payment_status === 'paid') {
        return 'Settled';
    }
    if (session.payment_status === 'processing' || session.payment_status === 'held') {
        return 'Authorized';
    }

    return null;
}

/** What the buyer is told when a session has nothing to record yet. */
export function notPaidReason(session: SessionState): string {
    if (session.payment_status === 'partially_paid') {
        return session.status === 'open'
            ? 'Only part of the payment has arrived: the payment page shows what is still to send.'
            : 'Only part of the payment arrived before the payment page closed. The store will be in touch about it.';
    }
    if (session.status === 'expired') {
        return 'The payment page closed before it was paid. Open it again to pay.';
    }

    return 'The order is not paid yet. Pay on the payment page, or choose another way to pay.';
}
