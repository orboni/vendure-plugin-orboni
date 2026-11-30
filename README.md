# Orboni for Vendure

Crypto payments for [Vendure](https://vendure.io): the buyer pays on Orboni's payment page, picking USDT, USDC, Bitcoin, Ethereum or another coin, from any wallet or exchange. The money goes straight to the wallets you set in the Orboni dashboard — Orboni never holds it — and the order is paid once the payment is final, by the webhook or the buyer's return, whichever comes first.

A payment plugin for Vendure 3, tested end to end on Vendure 3.8. Full guide: https://orboni.com/docs/vendure

## Install

```bash
npm install @orboni/vendure-plugin
```

```ts
// vendure-config.ts
import { OrboniPlugin } from '@orboni/vendure-plugin';

export const config: VendureConfig = {
  // …
  plugins: [
    // …
    OrboniPlugin.init(),
  ],
};
```

The plugin adds a scheduled task, `orboni-check-payments`, that records what a lost or failed webhook left out (below). Vendure 3.3 and later run it in the worker every 15 minutes when a scheduler is set up, as new projects have it: `DefaultSchedulerPlugin.init()` among the plugins. On Vendure before 3.3, call `OrboniService.checkPayments()` every 15 minutes from a job of your own.

## Set it up

1. In the Orboni dashboard, set the wallets you want to be paid to under Wallets, and copy a secret key under Developers → API keys — a test key (`sk_test_…`) first.
2. In the Vendure dashboard, open Settings → Payment methods, create one with the **Orboni** handler (say, "Crypto (USDT, USDC, BTC and more)", code `crypto`), enter the Secret key and the Return address of your storefront's page for a paid order. Assign it to your channel.
3. In the Orboni dashboard, under Developers → Webhooks, add an endpoint at `https://<your Vendure server>/payments/orboni/<channel token>` (the token is under Settings → Channels) with the `checkout.session.*` events, and enter its signing secret (`whsec_…`) as the payment method's Webhook signing secret.
4. Place an order, and on its payment page, signed in to the Orboni dashboard, press **Simulate payment**: the order is paid. Then swap in your live key (`sk_live_…`) and the live endpoint's secret. The key decides test or live at Orboni.

## The storefront

The storefront asks for the order's payment page, sends the buyer there, and records the payment when they come back. With a Return address such as `https://shop.example.com/order/{ORDER_CODE}?session={CHECKOUT_SESSION_ID}` the page knows both:

```graphql
# The payment step: the order has its customer, address and shipping.
mutation {
  createOrboniPaymentIntent(input: { paymentMethodCode: "crypto" }) {
    url        # send the buyer here
    sessionId
  }
}

# Back from the payment page:
mutation {
  addPaymentToOrder(input: { method: "crypto", metadata: { sessionId: "cs_…" } }) {
    ... on Order { code state }        # PaymentSettled, or PaymentAuthorized
    ... on ErrorResult { errorCode message }
  }
}
```

`createOrboniPaymentIntent` moves the active order to ArrangingPayment and also takes `successUrl` and `cancelUrl`, over the payment method's. Paying again opens the same page while the order's total stays the same. When the buyer is back before the money is final, `addPaymentToOrder` answers with an error that says why: show it, and let the buyer pay or choose another way. When the webhook was first, the order is no longer active: read it with `orderByCode`.

## How orders move

| Payment | Orboni says | In Vendure |
| --- | --- | --- |
| Paid in full | `complete, paid` | A Settled payment naming the coin, the order PaymentSettled |
| On the chain, not final yet; or held for your review | `processing, held` | An Authorized payment, the order PaymentAuthorized; settled by the webhook once paid |
| Part paid | `partially_paid` | Nothing recorded; the payment page asks the buyer for the rest |
| Back before paying | `open, unpaid` | Nothing recorded, the buyer told so |
| Ran out unpaid | `expired` | Nothing recorded |
| Money that paid it left the chain | `payment_reversed` | A private note on the order not to ship it until the dashboard shows it paid again, and another when it is paid in full again; the scheduled task sees it too when its webhook is lost |

The plugin reads every payment back from Orboni with your key before Vendure records it, so a webhook sent twice, late or out of order changes nothing, and a storefront cannot record a payment that is not there. An order taken back to AddingItems and changed gets a new page for its new total, and the old one is closed.

A payment Vendure could not save whole is saved on the next try: the payment, the order's state and its history are saved together, and the webhook is answered 503 until they are, so Orboni sends it again. Every 15 minutes the scheduled task lists the sessions paid, on their way or held in the last three days and records those Vendure does not have, settles an Authorized payment that became final, and for two days reads a paid order again, so money that left the chain is seen without its webhook. One order it cannot save keeps no other waiting. A payment Vendure declines (the order's total changed after its page opened) or cannot take (the order was cancelled) gets one note on the order, however often it is read again.

## Good to know

- The currency: the order's own — US dollars, euros, pounds, yen and 30-odd more. In a currency Orboni does not take, the intent fails with a reason.
- The least an order may be is worth $1.00; below it the intent fails with Orboni's reason.
- Refunds: the money is in your wallet, so send it back from there, then refund the payment in Vendure: it is recorded in Orboni, and nothing moves by itself.
- Several channels, or several Vendure servers, can share one Orboni project: each channel adds its own endpoint and acts only on its own orders. While a payment is recorded the order's row is locked (PostgreSQL, MySQL, MariaDB), so the webhook on two servers and the buyer's return at once record it once.
- What is sent: the order's outstanding amount and currency, its code, id and lines, the customer's email and the request's language. No address or phone number.

## Licence

MIT. Source: https://github.com/orboni/vendure-plugin-orboni
