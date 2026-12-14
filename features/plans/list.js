// The paid plans this app sells, in the order the page shows them. This is the
// one place to change a plan, its name or its price.
// (Rules and routes: features/plans/server.js. The page side: features/plans/client.js.)
//
// One plan:
//   {
//     id: 'pro',          // a short name of your own (a-z, 0-9, "-", "_"): what paidPlan(req) answers
//     name: 'Pro',        // shown on the card and on the checkout page
//     price: 900,         // in cents, so 900 is $9.00. At least 50.
//     every: 'month',     // 'month' or 'year' = a subscription; 'once' = one payment, theirs for good
//     about: 'One line',  // optional: a line under the name
//     perks: ['...'],     // optional: what they get, one short line each
//   }
//
// A new price is for new buyers: a subscriber keeps paying what they signed up
// for. Never reuse an id for a different thing, because whoever paid for that id
// still has it. No Stripe key, Price ID or webhook goes here or anywhere else in
// the app: the money goes to the Stripe account the owner connects from the chat
// ("Connect Stripe").
'use strict';

module.exports = {
  currency: 'usd',
  plans: [
    { id: 'pro', name: 'Pro', price: 900, every: 'month', about: 'Everything, for one person', perks: ['Every feature', 'Cancel any time'] },
  ],
};
