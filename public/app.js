'use strict';
const $ = s => document.querySelector(s);
let state = { settings: { enabled: true, instructions: '' }, commands: [], log: [] };
const notice = text => { $('#notice').textContent = text || ''; };
async function api(url, options = {}) {
  const r = await fetch(url, { cache: 'no-store', ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Не удалось выполнить действие. Попробуйте ещё раз.');
  return data;
}
function page() {
  const id = ['overview','settings','logs','commands'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
  document.querySelectorAll('.page').forEach(el => el.hidden = el.id !== id);
  document.querySelectorAll('.nav-link').forEach(el => el.classList.toggle('active', el.dataset.page === id));
}
function element(tag, cls, text) { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el; }
function renderEntries(target, list, limit) {
  target.replaceChildren();
  if (!list.length) { target.append(element('div', 'empty-state', 'Пока нет сообщений.')); return; }
  list.slice(-limit).reverse().forEach(item => {
    const row = element('div','entry'); const name = element('strong','', item.role === 'user' ? 'Вы' : 'Бот');
    const time = element('time','',new Date(item.at).toLocaleString('ru-RU', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' }));
    row.append(name,time,element('p','',item.text)); target.append(row);
  });
}
function render() {
  $('#enabled').checked = state.settings.enabled; $('#instructions').value = state.settings.instructions || '';
  $('#status-text').textContent = state.settings.enabled ? 'Бот включён' : 'Бот выключен';
  $('#stat-status').textContent = state.settings.enabled ? 'Включён' : 'Выключен';
  $('#stat-messages').textContent = state.log.length; $('#stat-commands').textContent = state.commands.length;
  renderEntries($('#recent'), state.log, 3); renderEntries($('#log-list'), state.log, 500);
  const chat = $('#chat-preview'); chat.replaceChildren();
  if (!state.log.length) chat.append(element('div','chat-empty','Напишите сообщение, чтобы начать диалог.'));
  state.log.slice(-8).forEach(item => { const b = element('div','bubble ' + item.role); b.append(element('small','', item.role === 'user' ? 'Вы' : 'Бот'),document.createTextNode(item.text)); chat.append(b); }); chat.scrollTop = chat.scrollHeight;
  const commands = $('#command-list'); commands.replaceChildren();
  if (!state.commands.length) commands.append(element('div','empty-state','Команд пока нет. Добавьте первую.'));
  state.commands.forEach(c => { const row = element('div','entry'); row.append(element('strong','',c.trigger),element('p','',c.response)); const del = element('button','secondary outline command-delete','Удалить'); del.type = 'button'; del.onclick = async () => { try { await api('/api/bot/commands?id='+encodeURIComponent(c.id),{ method:'DELETE' }); await load(); notice('Команда удалена.'); } catch(e){ notice(e.message); } }; row.append(del); commands.append(row); });
}
async function load() { state = await api('/api/bot'); render(); }
window.addEventListener('hashchange', page); page();
$('#settings-form').onsubmit = async e => { e.preventDefault(); try { await api('/api/bot/settings',{method:'POST',body:JSON.stringify({enabled:$('#enabled').checked,instructions:$('#instructions').value})}); await load(); notice('Настройки сохранены.'); } catch(err) { notice(err.message); } };
$('#command-form').onsubmit = async e => { e.preventDefault(); const form=e.currentTarget; try { await api('/api/bot/commands',{method:'POST',body:JSON.stringify({trigger:form.elements.trigger.value,response:form.elements.response.value})}); form.reset(); await load(); notice('Команда добавлена.'); } catch(err) { notice(err.message); } };
$('#clear-log').onclick = async () => { if (!confirm('Удалить всю историю сообщений?')) return; try { await api('/api/bot/log',{method:'DELETE'}); await load(); notice('Журнал очищен.'); } catch(e) { notice(e.message); } };
$('#chat-form').onsubmit = async e => { e.preventDefault(); const input=$('#chat-input'); const text=input.value.trim(); if(!text)return; const button=e.currentTarget.querySelector('button'); button.disabled=true; notice('Бот готовит ответ…'); try { const history=state.log.slice(-14).map(x=>({role:x.role,content:x.text})); history.push({role:'user',content:text}); await api('/api/ai/chat',{method:'POST',body:JSON.stringify({messages:history})}); input.value=''; await load(); notice(''); } catch(err) { await load().catch(()=>{}); notice(err.message); } finally { button.disabled=false; } };
$('#logout').onclick = async () => { try { await api('/api/owner/signout',{method:'POST'}); location.reload(); } catch(e) { notice(e.message); } };
(async () => { try { const me=await api('/api/owner/me'); if (!me.owner) { $('#locked').hidden=false; if(window.top!==window) $('#login').target='_blank'; return; } $('#workspace').hidden=false; if(!me.look) $('#logout').hidden=false; await load(); } catch(e) { notice('Не удалось загрузить приложение. Проверьте соединение.'); } })();
