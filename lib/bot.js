'use strict';
const crypto = require('crypto');
const guard = require('./guard');
const defaults = { enabled: true, instructions: '' };
function routes({ json, ownerOnly, store }) {
  const privateHeaders = { 'Cache-Control': 'private, no-store' };
  const send = (res, data, status = 200) => json(res, data, status, privateHeaders);
  return {
    'GET /api/bot': ownerOnly((req, res) => send(res, { settings: store.read('bot-settings', defaults), commands: store.read('bot-commands'), log: store.read('bot-log') })),
    'POST /api/bot/settings': ownerOnly(async (req, res) => {
      const body = await guard.readSmall(req, 8192);
      if (typeof body.enabled !== 'boolean' || typeof body.instructions !== 'string' || body.instructions.length > 2000) return send(res, { error: 'Проверьте настройки.' }, 400);
      send(res, store.write('bot-settings', { enabled: body.enabled, instructions: body.instructions.trim() }));
    }),
    'POST /api/bot/commands': ownerOnly(async (req, res) => {
      const body = await guard.readSmall(req, 8192);
      const trigger = typeof body.trigger === 'string' ? body.trigger.trim() : '';
      const response = typeof body.response === 'string' ? body.response.trim() : '';
      if (!trigger || trigger.length > 100 || !response || response.length > 2000) return send(res, { error: 'Заполните команду и ответ.' }, 400);
      const commands = store.read('bot-commands');
      if (commands.length >= 100) return send(res, { error: 'Достигнут предел: 100 команд.' }, 400);
      if (commands.some(c => c.trigger.toLowerCase() === trigger.toLowerCase())) return send(res, { error: 'Такая команда уже существует.' }, 400);
      commands.push({ id: crypto.randomUUID(), trigger, response });
      send(res, store.write('bot-commands', commands), 201);
    }),
    'DELETE /api/bot/commands': ownerOnly((req, res) => {
      const id = new URL(req.url, 'http://x').searchParams.get('id');
      send(res, store.write('bot-commands', store.read('bot-commands').filter(c => c.id !== id)));
    }),
    'DELETE /api/bot/log': ownerOnly((req, res) => { store.write('bot-log', []); send(res, { ok: true }); }),
  };
}
module.exports = { routes };
