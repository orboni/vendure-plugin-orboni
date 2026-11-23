# Changelog

## 1.0.0 - 2026-11-23

- First release: Orboni as a Vendure 3 payment method. `createOrboniPaymentIntent` in the Shop API opens the order's payment page; the payment is recorded by Orboni's signed webhook at `/payments/orboni/<channel token>`, or by `addPaymentToOrder` with `{ sessionId }` when the buyer is back — always read back from Orboni first.
- Paid: a Settled payment. On its way or held for review: an Authorized payment, settled once paid. A reversal leaves a private note on the order. Refunds made in Vendure are recorded in Orboni.
