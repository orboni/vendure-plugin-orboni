import { Controller, Headers, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { OrboniService } from './orboni.service';

/** Orboni's webhook: POST /payments/orboni/<channel token>. */
@Controller('payments')
export class OrboniController {
    constructor(private readonly service: OrboniService) {}

    @Post('orboni/:channelToken')
    async webhook(
        @Param('channelToken') channelToken: string,
        @Headers('webhook-signature') signature: string | undefined,
        @Req() request: Request & { rawBody?: Buffer },
        @Res() response: Response,
    ): Promise<void> {
        const answer = await this.service.handleWebhook(channelToken, request.rawBody, signature);
        response.status(answer.status).type('text/plain').send(answer.body);
    }
}
