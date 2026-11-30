# Changelog

## 1.0.1 - 2026-11-30

- A payment Vendure could not save whole is saved on the next try: the payment, the order's state and its history are saved in one transaction, and the webhook is answered 503 until they are, so Orboni sends it again. Before, a payment Vendure refused, or one Orboni could not be read for just then, was answered 200 and lost.
- A scheduled task, `orboni-check-payments`, every 15 minutes in the worker (Vendure 3.3 and later, with a scheduler such as `DefaultSchedulerPlugin`): it records a payment whose webhook was lost or failed, settles one that became final without its webhook, and for two days checks that a paid order is still paid on the chain. On older Vendure, call `OrboniService.checkPayments()` from a job of your own.
- Money that left the chain leaves its note once, whether its webhook or the check sees it first, and a second note when the order is paid in full again.
- The order's row is locked while a payment is recorded, so the webhook on two servers and the buyer's return at once record it once (PostgreSQL, MySQL and MariaDB; SQLite writes one transaction at a time).
- A payment Vendure declines (the order's total changed after its page opened) or cannot take (the order was cancelled) leaves one note, however often it is read again.

## 1.0.0 - 2026-11-23

- First release: Orboni as a Vendure 3 payment method. `createOrboniPaymentIntent` in the Shop API opens the order's payment page; the payment is recorded by Orboni's signed webhook at `/payments/orboni/<channel token>`, or by `addPaymentToOrder` with `{ sessionId }` when the buyer is back — always read back from Orboni first.
- Paid: a Settled payment. On its way or held for review: an Authorized payment, settled once paid. A reversal leaves a private note on the order. Refunds made in Vendure are recorded in Orboni.
