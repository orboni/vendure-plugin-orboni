export const ORBONI_PLUGIN_OPTIONS = Symbol('ORBONI_PLUGIN_OPTIONS');
export const loggerCtx = 'OrboniPlugin';
/** The handler's code, as a payment method names it in the dashboard. */
export const HANDLER_CODE = 'orboni';
/** Where Orboni's webhook comes: `/payments/orboni/<channel token>`. */
export const WEBHOOK_ROUTE = 'payments/orboni';

export interface OrboniPluginOptions {
    /** The API's address: only for testing against another Orboni. */
    apiUrl?: string;
}
