import { LanguageCode, PaymentMethodHandler } from '@vendure/core';
import { HANDLER_CODE } from './constants';
import { OrboniArgs, OrboniService } from './orboni.service';

let service: OrboniService;

const en = (value: string) => [{ languageCode: LanguageCode.en, value }];

/**
 * Orboni as a Vendure payment method: the buyer pays on Orboni's payment
 * page, in the coin and network they choose, straight to the merchant's own
 * wallets. Its settings are entered per payment method in the dashboard.
 */
export const orboniPaymentHandler = new PaymentMethodHandler({
    code: HANDLER_CODE,
    description: en('Orboni: crypto payments (USDT, USDC, BTC and more) to your own wallets'),
    args: {
        apiKey: {
            type: 'string',
            label: en('Secret key'),
            description: en('sk_live_… or sk_test_…, from Developers → API keys in the Orboni dashboard. The key decides test or live.'),
            ui: { component: 'password-form-input' },
        },
        webhookSecret: {
            type: 'string',
            required: false,
            label: en('Webhook signing secret'),
            description: en('whsec_…, from the endpoint you add under Developers → Webhooks at https://<your Vendure server>/payments/orboni/<channel token>.'),
            ui: { component: 'password-form-input' },
        },
        successUrl: {
            type: 'string',
            required: false,
            label: en('Return address'),
            description: en('Your storefront page the buyer comes back to once paid, unless the storefront passes its own. {ORDER_CODE} is replaced by the order code.'),
        },
        cancelUrl: {
            type: 'string',
            required: false,
            label: en('Back address'),
            description: en('Where the payment page\'s back link goes, unless the storefront passes its own. {ORDER_CODE} is replaced by the order code.'),
        },
    },
    init(injector) {
        service = injector.get(OrboniService);
    },
    createPayment(ctx, order, amount, args, metadata) {
        return service.createPayment(ctx, order, amount, args as OrboniArgs, metadata);
    },
    settlePayment(ctx, order, payment, args) {
        return service.settlePayment(payment, args as OrboniArgs);
    },
    createRefund(ctx, input, amount, order, payment, args) {
        return service.createRefund(ctx, input.reason, amount, order, payment, args as OrboniArgs);
    },
});
