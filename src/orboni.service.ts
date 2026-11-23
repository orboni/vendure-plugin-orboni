import { Inject, Injectable } from '@nestjs/common';
import {
    ActiveOrderService,
    CreatePaymentErrorResult,
    CreatePaymentResult,
    CreateRefundResult,
    HistoryService,
    Logger,
    Order,
    OrderService,
    OrderStateTransitionError,
    Payment,
    PaymentMethod,
    PaymentMethodService,
    PaymentMetadata,
    RequestContext,
    RequestContextService,
    SettlePaymentErrorResult,
    SettlePaymentResult,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { HistoryEntryType } from '@vendure/common/lib/generated-types';
import { Orboni, OrboniError } from 'orboni';
import type { CheckoutSession, CheckoutSessionCreateParams } from 'orboni';
import { HANDLER_CODE, loggerCtx, ORBONI_PLUGIN_OPTIONS, OrboniPluginOptions } from './constants';
import { supports, toOrboni } from './money';
import { notPaidReason, paymentState } from './status';

/** The payment method's settings, from the dashboard. */
export interface OrboniArgs {
    apiKey: string;
    webhookSecret?: string;
    successUrl?: string;
    cancelUrl?: string;
}

export interface PaymentIntentInput {
    paymentMethodCode: string;
    successUrl?: string | null;
    cancelUrl?: string | null;
}

export interface PaymentIntent {
    url: string;
    sessionId: string;
    expiresAt: Date;
}

export interface WebhookAnswer {
    status: number;
    body: string;
}

/** A payment that counts: not declined, failed or cancelled. */
const LIVE_PAYMENT_STATES = ['Created', 'Authorized', 'Settled'];

/** An open page is sent again only with this long still to run (seconds). */
const REUSE_MIN_SECONDS = 300;

@Injectable()
export class OrboniService {
    /** Work on one order at a time, so a webhook and the buyer's return never record one payment twice. */
    private readonly locks = new Map<string, Promise<unknown>>();

    constructor(
        @Inject(ORBONI_PLUGIN_OPTIONS) private readonly options: OrboniPluginOptions,
        private readonly activeOrderService: ActiveOrderService,
        private readonly orderService: OrderService,
        private readonly paymentMethodService: PaymentMethodService,
        private readonly historyService: HistoryService,
        private readonly requestContextService: RequestContextService,
        private readonly connection: TransactionalConnection,
    ) {}

    /**
     * The Shop API's `createOrboniPaymentIntent`: moves the active order to
     * ArrangingPayment and returns the payment page to send the buyer to.
     * An open page of the same order, total and currency is sent again; any
     * other open page of it is closed, so it can no longer be paid.
     */
    async createPaymentIntent(ctx: RequestContext, input: PaymentIntentInput): Promise<PaymentIntent> {
        let order = await this.activeOrderService.getActiveOrder(ctx, undefined);
        if (!order) {
            throw new UserInputError('There is no active order to pay.');
        }
        if (order.state !== 'ArrangingPayment') {
            const moved = await this.orderService.transitionToState(ctx, order.id, 'ArrangingPayment');
            if (moved instanceof OrderStateTransitionError) {
                throw new UserInputError(moved.transitionError || moved.message);
            }
        }
        order = (await this.orderService.findOne(ctx, order.id, ['lines', 'lines.productVariant', 'customer'])) ?? order;
        if (!order.customer?.emailAddress) {
            throw new UserInputError('The order needs a customer before it is paid.');
        }
        const method = await this.methodFor(ctx, order, input.paymentMethodCode);
        const args = this.argsOf(method);
        const currency = order.currencyCode.toLowerCase();
        if (!supports(currency)) {
            throw new UserInputError(`Orboni does not price in ${order.currencyCode}.`);
        }
        const outstanding = order.totalWithTax - (await this.coveredAmount(ctx, order));
        const amount = toOrboni(outstanding, currency);
        const client = this.client(args);

        const open = await this.call(async () =>
            await client.checkout.sessions.list({ client_reference_id: order.code, status: 'open', limit: 10 }),
        );
        const now = Math.floor(Date.now() / 1000);
        let reuse: CheckoutSession | undefined;
        for (const session of open.data) {
            if (session.metadata?.vendure_channel !== ctx.channel.token) {
                continue;
            }
            const same =
                session.amount_total === amount &&
                session.currency === currency &&
                session.metadata?.vendure_payment_method === method.code &&
                session.expires_at - now > REUSE_MIN_SECONDS;
            if (same && !reuse) {
                reuse = session;
            } else if (session.payment_status === 'unpaid') {
                // An older page for another total: closed, so it cannot be paid.
                await this.call(() => client.checkout.sessions.expire(session.id)).catch((error: Error) =>
                    Logger.warn(`Could not close ${session.id}: ${error.message}`, loggerCtx),
                );
            }
        }
        if (reuse) {
            return { url: reuse.url, sessionId: reuse.id, expiresAt: new Date(reuse.expires_at * 1000) };
        }

        const params: CheckoutSessionCreateParams = {
            amount,
            currency: currency as CheckoutSessionCreateParams['currency'],
            success_url: fill(text(input.successUrl) ?? text(args.successUrl), order.code),
            cancel_url: fill(text(input.cancelUrl) ?? text(args.cancelUrl), order.code),
            client_reference_id: order.code,
            customer_email: order.customer.emailAddress,
            description: describe(order),
            details: `Order ${order.code}`,
            locale: ctx.languageCode,
            metadata: {
                vendure_order_code: order.code,
                vendure_order_id: String(order.id),
                vendure_channel: ctx.channel.token,
                vendure_payment_method: method.code,
            },
        };
        // A second press within the same minute gets the same page back.
        const key = `vendure-${ctx.channel.token}-${order.code}-${amount}${currency}-${Math.floor(now / 60)}`;
        const session = await this.call(() => client.checkout.sessions.create(params, { idempotencyKey: key }));

        return { url: session.url, sessionId: session.id, expiresAt: new Date(session.expires_at * 1000) };
    }

    /**
     * The handler's createPayment: records a payment only as Orboni has it,
     * read back with the merchant's key. Called by the webhook, and by the
     * storefront's `addPaymentToOrder` with `{ sessionId }` when the buyer is
     * back. A session not paid yet records nothing.
     */
    async createPayment(
        ctx: RequestContext,
        order: Order,
        amount: number,
        args: OrboniArgs,
        metadata: PaymentMetadata,
    ): Promise<CreatePaymentResult | CreatePaymentErrorResult> {
        const sessionId = typeof metadata?.sessionId === 'string' ? metadata.sessionId : '';
        if (!/^cs_(live|test)_\w+$/.test(sessionId)) {
            throw new UserInputError('Orboni needs the payment page\'s session: pass { sessionId } in the metadata.');
        }
        let session: CheckoutSession;
        try {
            session = await this.client(args).checkout.sessions.retrieve(sessionId);
        } catch (error) {
            return { amount, state: 'Error', errorMessage: `Orboni: ${(error as Error).message}` };
        }
        if (session.client_reference_id !== order.code || session.metadata?.vendure_channel !== ctx.channel.token) {
            throw new UserInputError('This Orboni payment is not this order\'s.');
        }
        if (session.currency !== order.currencyCode.toLowerCase() || session.amount_total !== toOrboni(amount, order.currencyCode)) {
            return {
                amount,
                state: 'Declined',
                errorMessage: 'The order\'s total changed after its payment page was opened, so this payment does not pay it. The store will be in touch about it.',
            };
        }
        if (await this.recorded(ctx, order, session.id)) {
            throw new UserInputError('This payment is already recorded on the order.');
        }
        const state = paymentState(session);
        if (!state) {
            throw new UserInputError(notPaidReason(session));
        }

        return { amount, state, transactionId: session.id, metadata: paymentMetadata(session) };
    }

    /** The handler's settlePayment: an authorized payment is settled once Orboni says it is paid. */
    async settlePayment(payment: Payment, args: OrboniArgs): Promise<SettlePaymentResult | SettlePaymentErrorResult> {
        const session = await this.client(args).checkout.sessions.retrieve(payment.transactionId);
        if (paymentState(session) === 'Settled') {
            return { success: true, metadata: paymentMetadata(session) };
        }

        return {
            success: false,
            state: 'Authorized',
            errorMessage: `Orboni session ${session.id} is not paid yet (${session.status}, ${session.payment_status}).`,
        };
    }

    /**
     * The handler's createRefund. Orboni holds no money, so nothing is sent:
     * the refund you sent from your own wallet is recorded against the
     * session, where the dashboard shows it. Send the money first.
     */
    async createRefund(
        ctx: RequestContext,
        reason: string | null | undefined,
        amount: number,
        order: Order,
        payment: Payment,
        args: OrboniArgs,
    ): Promise<CreateRefundResult> {
        try {
            const refund = await this.client(args).refunds.create({
                checkout_session: payment.transactionId,
                amount: toOrboni(amount, order.currencyCode),
                reason: 'requested_by_customer',
                note: (reason ? `Recorded from Vendure: ${reason}` : 'Recorded from Vendure').slice(0, 500),
            });

            return { state: 'Settled', transactionId: refund.id, metadata: { orboniRefund: refund.id } };
        } catch (error) {
            Logger.warn(`Refund of ${payment.transactionId} was not recorded: ${(error as Error).message}`, loggerCtx);

            return { state: 'Failed', transactionId: payment.transactionId, metadata: { message: `Orboni: ${(error as Error).message}` } };
        }
    }

    /**
     * Orboni's webhook, at /payments/orboni/<channel token>. Events of
     * sessions this channel did not make (another store on the same Orboni
     * project) are answered 200 and left alone. Every change is made from the
     * session as Orboni has it now, so an event sent twice, late or out of
     * order changes nothing.
     */
    async handleWebhook(channelToken: string, rawBody: Buffer | undefined, signature: string | undefined): Promise<WebhookAnswer> {
        if (!rawBody?.length) {
            return { status: 400, body: 'No body.' };
        }
        let unverified: { type?: string; data?: { object?: Partial<CheckoutSession> } };
        try {
            unverified = JSON.parse(rawBody.toString('utf8'));
        } catch {
            return { status: 400, body: 'Not JSON.' };
        }
        const unverifiedSession = unverified?.data?.object;
        if (unverifiedSession?.object !== 'checkout.session' || unverifiedSession.metadata?.vendure_channel !== channelToken) {
            return { status: 200, body: 'Not this store\'s.' };
        }
        let ctx: RequestContext;
        try {
            ctx = await this.requestContextService.create({ apiType: 'admin', channelOrToken: channelToken });
        } catch {
            return { status: 404, body: 'No such channel.' };
        }
        // An unknown token falls back to the default channel: it is not that channel.
        if (ctx.channel.token !== channelToken) {
            return { status: 404, body: 'No such channel.' };
        }
        const methodCode = String(unverifiedSession.metadata?.vendure_payment_method ?? '');
        const method = (await this.paymentMethodService.findAll(ctx)).items.find(
            (m) => m.code === methodCode && m.handler.code === HANDLER_CODE,
        );
        if (!method) {
            return { status: 404, body: 'No Orboni payment method with that code in this channel.' };
        }
        const args = this.argsOf(method);
        if (!text(args.webhookSecret)) {
            Logger.warn(`A webhook came, but the payment method ${method.code} has no webhook signing secret: it was not read.`, loggerCtx);

            return { status: 503, body: 'No webhook signing secret is set.' };
        }
        const client = this.client(args);
        let event;
        try {
            event = await client.webhooks.constructEvent(rawBody, signature, (args.webhookSecret as string).trim());
        } catch (error) {
            Logger.warn(`A webhook was refused: ${(error as Error).message}`, loggerCtx);

            return { status: 401, body: 'Bad signature.' };
        }
        const sent = (event.data as { object?: CheckoutSession } | undefined)?.object;
        if (!sent?.id) {
            return { status: 200, body: 'Nothing to do.' };
        }
        let session: CheckoutSession;
        try {
            session = await client.checkout.sessions.retrieve(sent.id);
        } catch (error) {
            const status = error instanceof OrboniError ? error.statusCode : undefined;
            if (status === undefined || status >= 500 || status === 429) {
                return { status: 503, body: 'Orboni could not be read; send it again.' };
            }

            return { status: 200, body: 'Not a session of this key.' };
        }
        const code = session.client_reference_id;
        if (!code || session.metadata?.vendure_channel !== channelToken) {
            return { status: 200, body: 'Not this store\'s.' };
        }

        return this.locked(code, () =>
            this.connection.withTransaction(ctx, async (tx) => {
                const order = await this.orderService.findOneByCode(tx, code);
                if (!order) {
                    return { status: 200, body: 'No such order.' };
                }
                await this.apply(tx, order, method, event.type, session);

                return { status: 200, body: 'Ok' };
            }),
        );
    }

    private async apply(ctx: RequestContext, order: Order, method: PaymentMethod, type: string, session: CheckoutSession): Promise<void> {
        if (type === 'checkout.session.payment_reversed') {
            await this.note(
                ctx,
                order,
                `Orboni: money that paid this order left the chain (session ${session.id}). Do not ship it until the Orboni dashboard shows it paid again.`,
            );

            return;
        }
        const state = paymentState(session);
        if (!state) {
            return;
        }
        const existing = await this.recorded(ctx, order, session.id);
        if (existing) {
            if (existing.state === 'Authorized' && state === 'Settled') {
                const settled = await this.orderService.settlePayment(ctx, existing.id);
                if (!(settled instanceof Payment)) {
                    Logger.error(`Payment ${existing.id} of order ${order.code} was not settled: ${settled.message}`, loggerCtx);
                }
            }

            return;
        }
        if (order.state === 'AddingItems' || order.state === 'ArrangingShipping' as string) {
            const moved = await this.orderService.transitionToState(ctx, order.id, 'ArrangingPayment');
            if (moved instanceof OrderStateTransitionError) {
                await this.note(ctx, order, `Orboni: session ${session.id} is paid, but the order could not take the payment: ${moved.transitionError || moved.message}`);

                return;
            }
        }
        const added = await this.orderService.addPaymentToOrder(ctx, order.id, { method: method.code, metadata: { sessionId: session.id } });
        if (!(added instanceof Order)) {
            const reason = 'paymentErrorMessage' in added && added.paymentErrorMessage ? added.paymentErrorMessage : added.message;
            Logger.error(`Session ${session.id} was not recorded on order ${order.code}: ${reason}`, loggerCtx);
            await this.note(ctx, order, `Orboni: session ${session.id} is paid, but it was not recorded on the order: ${reason}`);
        }
    }

    /** The payment of this session already on the order, if any. */
    private async recorded(ctx: RequestContext, order: Order, sessionId: string): Promise<Payment | undefined> {
        const payments = await this.connection
            .getRepository(ctx, Payment)
            .find({ where: { order: { id: order.id }, transactionId: sessionId } });

        return payments.find((p) => LIVE_PAYMENT_STATES.includes(p.state));
    }

    /** What payments already cover of the order. */
    private async coveredAmount(ctx: RequestContext, order: Order): Promise<number> {
        const payments = await this.connection.getRepository(ctx, Payment).find({ where: { order: { id: order.id } } });

        return payments.filter((p) => p.state === 'Authorized' || p.state === 'Settled').reduce((sum, p) => sum + p.amount, 0);
    }

    private async methodFor(ctx: RequestContext, order: Order, code: string): Promise<PaymentMethod> {
        const quotes = await this.paymentMethodService.getEligiblePaymentMethods(ctx, order);
        const quote = quotes.find((q) => q.code === code);
        if (!quote || !quote.isEligible) {
            throw new UserInputError(quote?.eligibilityMessage || `The payment method ${code} cannot pay this order.`);
        }
        const method = (await this.paymentMethodService.findAll(ctx)).items.find((m) => m.code === code);
        if (!method || method.handler.code !== HANDLER_CODE) {
            throw new UserInputError(`The payment method ${code} is not an Orboni one.`);
        }

        return method;
    }

    private argsOf(method: PaymentMethod): OrboniArgs {
        const args: Record<string, string> = {};
        for (const arg of method.handler.args) {
            args[arg.name] = arg.value;
        }

        return args as unknown as OrboniArgs;
    }

    client(args: OrboniArgs): Orboni {
        const key = String(args.apiKey ?? '').trim();
        if (!/^sk_(live|test)_/.test(key)) {
            throw new UserInputError('The Orboni payment method has no secret key: set sk_live_… or sk_test_… in its settings.');
        }

        return new Orboni(key, this.options.apiUrl ? { baseUrl: this.options.apiUrl } : {});
    }

    private async note(ctx: RequestContext, order: Order, note: string): Promise<void> {
        await this.historyService.createHistoryEntryForOrder(
            { ctx, orderId: order.id, type: HistoryEntryType.ORDER_NOTE, data: { note } },
            false,
        );
    }

    /** An Orboni call, its refusal turned into an error with Orboni's own words. */
    private async call<T>(fn: () => Promise<T>): Promise<T> {
        try {
            return await fn();
        } catch (error) {
            if (error instanceof OrboniError) {
                Logger.warn(`Orboni refused: ${error.message}`, loggerCtx);
                throw new UserInputError(`Orboni: ${error.message}`);
            }
            throw error;
        }
    }

    private async locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const before = this.locks.get(key) ?? Promise.resolve();
        const run = before.catch(() => undefined).then(fn);
        this.locks.set(key, run);
        try {
            return await run;
        } finally {
            if (this.locks.get(key) === run) {
                this.locks.delete(key);
            }
        }
    }
}

/** What the payment keeps: `public` is what the Shop API shows. */
function paymentMetadata(session: CheckoutSession): PaymentMetadata {
    return {
        sessionId: session.id,
        livemode: session.livemode,
        public: {
            asset: session.payment?.asset ?? null,
            coin: session.payment?.coin ?? null,
            network: session.payment?.chain ?? null,
            amount: session.payment?.amount ?? null,
        },
    };
}

/** The order's lines, as "Blue mug × 2, Tea × 1", cut to Orboni's 250 characters. */
function describe(order: Order): string | null {
    const lines = (order.lines ?? [])
        .map((line) => `${line.productVariant?.name ?? 'Item'} × ${line.quantity}`)
        .join(', ');
    if (lines === '') {
        return null;
    }

    return lines.length > 250 ? `${lines.slice(0, 249)}…` : lines;
}

function fill(url: string | null, code: string): string | null {
    return url ? url.replace(/\{ORDER_CODE\}/g, encodeURIComponent(code)) : null;
}

function text(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

