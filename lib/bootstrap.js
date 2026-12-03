// cr: Abdul MD
// lib/bootstrap.js — executed sab se start ki taraf se bot.js.
// Agar dependency abhi nahi Installed (kasus General mein panel: user sirf upload script phir click karein Start),
// bot installing khud ke zariye `npm install`, phir aage barhein Road. User nahi zaroorat hai typing kar rahe hain kya pun.
'use strict'
const fs = require('fs')
const path = require('path')
const cp = require('child_process')

const root = path.join(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const installed = (name) => fs.existsSync(path.join(root, 'node_modules', ...name.split('/'), 'package.json'))
const missing = () => Object.keys(pkg.dependencies || {}).filter((n) => !installed(n))

function npm(args) {
  const r = cp.spawnSync('npm', args, {
    cwd: root,
    stdio: 'ignore', // senyap: nahi show kar raha hai log npm console mein panel
    shell: process.platform === 'win32',
    env: { ...process.env, npm_config_cache: path.join(root, '.npm-cache'), npm_config_loglevel: 'silent', npm_config_legacy_peer_deps: 'true', npm_config_update_notifier: 'false' }
  })
  return r.status === 0
}

function ensure() {
  let miss = missing()
  if (!miss.length) return
  console.log('[Abdul MD] Menyiapkan bot, thora intezar karein...')
  const base = ['install', '--no-audit', '--no-fund', '--legacy-peer-deps']
  // 1) install karein Complete (Included Package opsional); 2) agar nakaam, install karein jo mandatory sirf
  if (!npm(base)) {
    npm([...base, '--omit=optional'])
  }
  // 3) ek Package bermasalah nahi ijazat menggagalkan sab kuch: install karein sisanya ek per ek
  miss = missing()
  if (miss.length) {
    for (const n of miss) npm(['install', `${n}@${pkg.dependencies[n]}`, '--no-audit', '--no-fund', '--legacy-peer-deps', '--no-save'])
    miss = missing()
  }
  const CRITICAL = ['@whiskeysockets/baileys', '@hapi/boom', 'pino', 'axios']
  const lackCritical = miss.filter((n) => CRITICAL.includes(n))
  if (lackCritical.length) {
    console.log('\n[Abdul MD] Package inti abhi nahi Installed: ' + lackCritical.join(', '))
    console.log('[Abdul MD] Aam taur par kyunke RAM/disk panel bhara hua ya Connection putus. Make sure karein RAM panel Min 1GB aur disk sirf, phir click karein Start dobara.')
    process.exit(1)
  }
  // Package opsional jo nakaam sirf dicatat slow; feature Related sirf jo nahi Road
}

try {
  ensure()
} catch (err) {
  console.log('[Abdul MD] Nakaam checking dependency:', err.message)
}
