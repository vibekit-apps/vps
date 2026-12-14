// The outside APIs this app may read, by name. The page asks
//   GET /api/live-data/get?source=<name>&<param>=<value>
// and the server fetches the address below, so an API key never reaches the
// page and the browser's cross-site rules do not apply.
//
// One entry:
//   name: {
//     url: 'https://api.example.com/v1/weather?q={city}&appid={key}',
//                         // https only. {name} marks a value filled in below; never in the host.
//     params: { city: null, units: 'metric' },
//                         // what the page may send: null = must be sent, a text = used when it is not
//     secrets: { key: 'WEATHER_API_KEY' },
//                         // filled from an environment variable, never from the page
//     header: { name: 'Authorization', env: 'WEATHER_API_KEY', prefix: 'Bearer ' },
//                         // or send the key as a request header instead
//     ttl: 600,           // seconds an answer is kept and reused (default 60)
//   },
// Only what is listed here can be fetched: the page cannot name an address.
// The API must answer JSON, in under 8 seconds and under 1 MB, at this exact
// address (a redirect is refused).
'use strict';

module.exports = {
  // Currency rates (European Central Bank, through frankfurter.dev). No key needed.
  //   /api/live-data/get?source=rates&base=USD&symbols=EUR,GBP
  rates: {
    url: 'https://api.frankfurter.dev/v1/latest?base={base}&symbols={symbols}',
    params: { base: 'EUR', symbols: 'USD,GBP,JPY' },
    ttl: 3600,
  },
};
