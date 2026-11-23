const assert = require('node:assert/strict');
const { test } = require('node:test');
const { toOrboni, fromOrboni, supports, paymentState, notPaidReason } = require('../dist/index.js');

test('turns Vendure amounts (hundredths in every currency) into Orboni\'s smallest unit', () => {
    assert.equal(toOrboni(2490, 'usd'), 2490);
    assert.equal(toOrboni(2490, 'EUR'), 2490);
    assert.equal(toOrboni(150000, 'jpy'), 1500);
    assert.equal(toOrboni(150050, 'JPY'), 1501);
    assert.equal(toOrboni(1999, 'clp'), 20);
    assert.throws(() => toOrboni(-1, 'usd'));
    assert.throws(() => toOrboni(1.5, 'usd'));
    assert.equal(fromOrboni(2490, 'usd'), 2490);
    assert.equal(fromOrboni(1500, 'jpy'), 150000);
    assert.equal(supports('USD'), true);
    assert.equal(supports('xau'), false);
});

test('reads a session in Vendure terms', () => {
    const s = (status, payment_status) => paymentState({ status, payment_status });
    assert.equal(s('complete', 'paid'), 'Settled');
    assert.equal(s('open', 'processing'), 'Authorized');
    assert.equal(s('expired', 'held'), 'Authorized');
    assert.equal(s('open', 'partially_paid'), null);
    assert.equal(s('open', 'unpaid'), null);
    assert.equal(s('expired', 'unpaid'), null);
});

test('tells the buyer why nothing was recorded', () => {
    assert.match(notPaidReason({ status: 'open', payment_status: 'unpaid' }), /not paid yet/);
    assert.match(notPaidReason({ status: 'expired', payment_status: 'unpaid' }), /closed before/);
    assert.match(notPaidReason({ status: 'open', payment_status: 'partially_paid' }), /part of the payment/);
});
