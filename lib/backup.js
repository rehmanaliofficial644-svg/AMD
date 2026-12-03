// cr: Abdul MD
// lib/backup.js — Auto-Backup Critical Database JSONs to Owner WhatsApp (Railway Persistence)
'use strict'

const fs = require('fs')
const path = require('path')

const DB_DIR = path.join(__dirname, '..', 'database')
const TARGET_FILES = ['referrals.json', 'premx.json', 'forcejoin.json', 'users.json', 'owners.json', 'botcustom.json', 'autoview.json', 'xvideo_cfg.json']

function buildBackupBuffer() {
  const bundle = { exportedAt: new Date().toISOString(), bot: global.botname || 'Abdul MD', files: {} }
  for (const fn of TARGET_FILES) {
    const p = path.join(DB_DIR, fn)
    if (fs.existsSync(p)) {
      try { bundle.files[fn] = JSON.parse(fs.readFileSync(p, 'utf8')) } catch {}
    }
  }
  return Buffer.from(JSON.stringify(bundle, null, 2), 'utf8')
}

async function sendBackupToOwner(sock) {
  const s = sock || global.sock
  const ownerNum = String(global.ownernumber || '').replace(/\D/g, '')
  if (!s || !ownerNum) return false
  const jid = `${ownerNum}@s.whatsapp.net`
  const buf = buildBackupBuffer()
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
  await s.sendMessage(jid, {
    document: buf,
    mimetype: 'application/json',
    fileName: `Abdul_MD_Backup_${stamp}.json`,
    caption: '💾 *Abdul MD Auto-Backup*\nReferrals, Premium, ForceJoin Channels aur Users ka backup mehfooz kar lein.'
  })
  return true
}

let timer = null
function startAutoBackup(hours = 6) {
  if (timer) return
  timer = setInterval(() => {
    sendBackupToOwner(global.sock).catch(() => {})
  }, hours * 3600 * 1000)
  if (timer.unref) timer.unref()
}

module.exports = { buildBackupBuffer, sendBackupToOwner, startAutoBackup }
