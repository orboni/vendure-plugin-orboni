import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, Permission, RequestContext, Transaction } from '@vendure/core';
import { OrboniService, PaymentIntent, PaymentIntentInput } from './orboni.service';

@Resolver()
export class OrboniShopResolver {
    constructor(private readonly service: OrboniService) {}

    @Mutation()
    @Transaction()
    @Allow(Permission.Owner)
    createOrboniPaymentIntent(@Ctx() ctx: RequestContext, @Args('input') input: PaymentIntentInput): Promise<PaymentIntent> {
        return this.service.createPaymentIntent(ctx, input);
    }
}
