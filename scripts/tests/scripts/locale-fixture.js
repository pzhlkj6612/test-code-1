// SPDX-License-Identifier: Apache-2.0
'use strict'

module.exports = `function locale(t,cli){const e=cli.locale;return e?e.toLowerCase():typeof t?.locale=="string"?t.locale.toLowerCase():void 0}
async function resolve(t,e,i){const n=await $F(i);if(!n)return Tl(t,e,i);const o=BF(n,t);return o}`
