import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
if (existsSync('.env')) throw Error('An .env file already exists. Keeping your settings.')
const secret = () => randomBytes(32).toString('hex')
writeFileSync(
  '.env',
  ['JWT_SECRET', 'ADMIN_PASSWORD', 'VIEWER_PASSWORD', 'PG_PASSWORD']
    .map((k) => k + '=' + secret())
    .join('\n') + '\nWEB_PORT=3001\n',
  { mode: 0o600, flag: 'wx' },
)
console.log('Generated .env for Compose. Read the two login passwords there.')
