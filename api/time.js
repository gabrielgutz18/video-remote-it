'use strict';
const { endpoint } = require('./_lib/http');

/* Screens set their clocks from this, so it does no other work. */
module.exports = endpoint('GET', async () => ({ now: Date.now() }));
