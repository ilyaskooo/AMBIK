#!/usr/bin/env node
// Помощник: получить GOOGLE_REFRESH_TOKEN для Google Drive (бесплатно).
// Запуск: node scripts/setup-google-oauth.js
// Скрипт ничего не сохраняет на диск и ничего не отправляет, кроме запросов к Google OAuth.
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const SCOPE = 'https://www.googleapis.com/auth/drive';
const REDIRECT = 'http://localhost:53682';

console.log(`
AMBIK — настройка Google Drive (OAuth2)

1. Откройте https://console.cloud.google.com/ и создайте проект (или выберите существующий).
2. APIs & Services → Library → включите «Google Drive API».
3. APIs & Services → OAuth consent screen: тип External, заполните название, добавьте свой Google-аккаунт
   в Test users, затем нажмите «Publish app» (In production). Иначе refresh token для приложения
   в статусе Testing перестанет работать через 7 дней.
4. APIs & Services → Credentials → Create credentials → OAuth client ID → тип «Desktop app».
   Скопируйте Client ID и Client secret.
`);

const rl = readline.createInterface({ input: stdin, output: stdout });
const clientId = (process.env.GOOGLE_CLIENT_ID || await rl.question('Client ID: ')).trim();
const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || await rl.question('Client secret: ')).trim();

const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent',
});
console.log('\n5. Откройте эту ссылку в браузере и разрешите доступ к Google Drive:\n\n' + authUrl + '\n');
console.log('После разрешения браузер перейдёт на ' + REDIRECT + '/?code=... (страница не откроется — это нормально).');
const input = (await rl.question('Вставьте полный адрес из адресной строки (или только code): ')).trim();
rl.close();

let code = input;
try { const u = new URL(input); code = u.searchParams.get('code') || input; } catch { /* это сам code */ }
code = decodeURIComponent(code);

const res = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: REDIRECT, grant_type: 'authorization_code' }),
});
const data = await res.json().catch(() => ({}));
if (!res.ok || !data.refresh_token) {
  console.error('\nНе удалось получить refresh token:', data.error_description || data.error || res.status);
  console.error('Код одноразовый и быстро истекает — запустите скрипт ещё раз и получите новый code.');
  process.exit(1);
}
console.log('\nГотово. Добавьте в Render → Environment (не в репозиторий!):');
console.log('  GOOGLE_CLIENT_ID=' + clientId);
console.log('  GOOGLE_CLIENT_SECRET=<client-secret>');
console.log('  GOOGLE_REFRESH_TOKEN=' + data.refresh_token);
console.log('\nНикому не передавайте эти значения и не коммитьте их в Git.');
