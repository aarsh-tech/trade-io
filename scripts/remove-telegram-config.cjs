// Remove retired Telegram configuration without printing credential values.
const fs = require('node:fs');
for (const path of ['.env', '.env.production', 'apps/auth-service/.env', 'apps/auth-service/.env.production']) {
  if (!fs.existsSync(path)) continue;
  const source = fs.readFileSync(path, 'utf8');
  const lines = source.split(/(?<=\n)/);
  const remaining = lines.filter(line =>
    !/^\s*(?:export\s+)?TELEGRAM_(?:BOT_TOKEN|CHAT_ID)\s*=/.test(line) &&
    !/^\s*(?:export\s+)?ALERT_WEBHOOK_URL\s*=.*api\.telegram\.org/i.test(line));
  if (remaining.length !== lines.length) fs.writeFileSync(path, remaining.join(''));
  console.log(`${path}: removed ${lines.length - remaining.length} retired Telegram settings`);
}
