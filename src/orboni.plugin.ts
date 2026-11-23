import { PluginCommonModule, Type, VendurePlugin } from '@vendure/core';
import { raw } from 'body-parser';
import { gql } from 'graphql-tag';
import { ORBONI_PLUGIN_OPTIONS, OrboniPluginOptions, WEBHOOK_ROUTE } from './constants';
import { OrboniController } from './orboni.controller';
import { orboniPaymentHandler } from './orboni.handler';
import { OrboniShopResolver } from './orboni.resolver';
import { OrboniService } from './orboni.service';

/** The webhook's body as it came, for its signature. */
const rawBody = raw({
    type: '*/*',
    limit: '1mb',
    verify(request, _response, buffer) {
        (request as unknown as { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    },
});

const shopSchema = gql`
    input OrboniPaymentIntentInput {
        "The code of an Orboni payment method eligible for the order."
        paymentMethodCode: String!
        "Where the buyer comes back once paid; {ORDER_CODE} is replaced. Default: the payment method's Return address."
        successUrl: String
        "Where the payment page's back link goes; {ORDER_CODE} is replaced. Default: the payment method's Back address."
        cancelUrl: String
    }

    type OrboniPaymentIntent {
        "The payment page: send the buyer there."
        url: String!
        "The Orboni session, cs_…: pass it as { sessionId } to addPaymentToOrder when the buyer is back."
        sessionId: String!
        expiresAt: DateTime!
    }

    extend type Mutation {
        "Moves the active order to ArrangingPayment and returns its Orboni payment page."
        createOrboniPaymentIntent(input: OrboniPaymentIntentInput!): OrboniPaymentIntent!
    }
`;

/**
 * Crypto payments through Orboni.
 *
 * ```ts
 * plugins: [OrboniPlugin.init()]
 * ```
 *
 * Then add a payment method with the Orboni handler in the dashboard, and an
 * Orboni webhook endpoint at /payments/orboni/<channel token>.
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    controllers: [OrboniController],
    providers: [{ provide: ORBONI_PLUGIN_OPTIONS, useFactory: () => OrboniPlugin.options }, OrboniService],
    configuration: (config) => {
        config.paymentOptions.paymentMethodHandlers.push(orboniPaymentHandler);
        config.apiOptions.middleware.push({ route: `/${WEBHOOK_ROUTE}`, handler: rawBody, beforeListen: true });

        return config;
    },
    shopApiExtensions: { schema: shopSchema, resolvers: [OrboniShopResolver] },
    compatibility: '^3.0.0',
})
export class OrboniPlugin {
    static options: OrboniPluginOptions = {};

    static init(options: OrboniPluginOptions = {}): Type<OrboniPlugin> {
        OrboniPlugin.options = options;

        return OrboniPlugin;
    }
}
