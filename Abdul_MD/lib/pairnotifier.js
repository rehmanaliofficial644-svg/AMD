// cr: Abdul MD
// lib/pairnotifier.js — Dedicated, Independent WhatsApp Session ONLY for PAIR_NOTIFIER_NUMBER
// Never shares auth/state with Servers 1-10 or Main Bot. Sends every pairing code message via FIFO queue.
'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const pino = require('pino')
const QRCode = require('qrcode')
const config = require('../config.js')
const speedcache = require('./speedcache.js')
const paircode = require('./paircode.js')

const silentLogger = pino({ level: 'silent' })
const NOTIFIER_AUTH_DIR = config.resolveDataPath('sessions', 'notifier')
const OWNER_ALERT_COOLDOWN_MS = 10 * 60 * 1000 // Rate-limited to once per 10 minutes
const MAX_RETRIES = 3

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const randomSendDelay = () => 2000 + Math.floor(Math.random() * 2001) // 2-4 seconds between messages

const state = {
  sock: null,
  status: 'disconnected', // disconnected | initializing | waiting_qr | waiting_code | logging_in | connected | logged_out
  qrDataUrl: null,
  pairingCode: null,
  connectedAt: null,
  lastSendAt: null,
  lastError: null,
  totalSent: 0,
  totalFailed: 0,
  retries: 0,
  bootGen: 0,
  reconnectTimer: null,
  lastOwnerAlertAt: 0,
  queue: [],
  processingQueue: false
}

function getNotifierNumber() {
  return config.PAIR_NOTIFIER_NUMBER
}

function isConnected() {
  return state.status === 'connected' && !!state.sock && !!state.sock.user
}

function getStatus() {
  return {
    number: getNotifierNumber(),
    maskedNumber: config.maskPhone(getNotifierNumber()),
    status: state.status,
    connected: isConnected(),
    pairingCode: state.pairingCode,
    qrDataUrl: state.qrDataUrl,
    connectedAt: state.connectedAt,
    lastSendAt: state.lastSendAt,
    lastError: state.lastError,
    queueLength: state.queue.length,
    totalSent: state.totalSent,
    totalFailed: state.totalFailed,
    authDir: NOTIFIER_AUTH_DIR
  }
}

async function alertOwnerOnce(reason) {
  const now = Date.now()
  if ((now - state.lastOwnerAlertAt) < OWNER_ALERT_COOLDOWN_MS) return false
  state.lastOwnerAlertAt = now
  console.log(`[NOTIFIER] Alerting OWNER (${config.maskPhone(config.OWNER_NUMBER)}): ${reason}`)
  const mainSock = global.sock
  if (mainSock && typeof mainSock.sendMessage === 'function' && mainSock.user) {
    try {
      await mainSock.sendMessage(config.OWNER_JID, {
        text: [
          '⚠️ *PAIR NOTIFIER OFFLINE ALERT*',
          `▸ *Notifier* : +${getNotifierNumber()}`,
          `▸ *Status*   : ${state.status}`,
          `▸ *Reason*   : ${reason}`,
          `▸ *Queue*    : ${state.queue.length} pending`,
          '',
          '_Website par pairing code phir bhi show ho raha hai. Notifier dobara connect karne ke liye Owner Menu kholein ya *.notifierstatus* check karein._'
        ].join('\n')
      })
      return true
    } catch (e) {
      console.log(`[NOTIFIER] Owner alert send failed: ${e?.message || e}`)
    }
  }
  return false
}

// Check if a target phone exists on WhatsApp using notifier socket (or main socket as read-only lookup)
async function checkNumberOnWhatsApp(rawPhone) {
  const digits = config.toDigits(rawPhone)
  if (!digits) return { checked: false, exists: false }
  const lookupSock = isConnected() ? state.sock : (global.sock && global.sock.user ? global.sock : null)
  if (!lookupSock || typeof lookupSock.onWhatsApp !== 'function') {
    return { checked: false, exists: true } // Cannot check while offline, don't falsely block
  }
  try {
    const res = await Promise.race([
      lookupSock.onWhatsApp(config.toJid(digits)),
      new Promise((_, rej) => setTimeout(() => rej(new Error('lookup timeout')), 8000))
    ])
    const hit = Array.isArray(res) ? res[0] : res
    if (hit && hit.exists === false) {
      return { checked: true, exists: false }
    }
    return { checked: true, exists: true, jid: hit?.jid || config.toJid(digits) }
  } catch {
    return { checked: false, exists: true }
  }
}

function buildPairMessage({ code, serverId, targetPhone }) {
  const prettyCode = String(code || '').replace(/^([A-Z0-9]{4})([A-Z0-9]{4})$/i, '$1-$2')
  const botName = config.botName || 'Abdul MD'
  const ownerNum = config.OWNER_NUMBER
  return [
    `🔐 *${prettyCode}* — ${botName} Verification / Pairing Code`,
    '',
    '╭───「 📩 *WHATSAPP PAIRING CODE* 」───╮',
    `│ 🔑 *Code*   : *${prettyCode}*`,
    `│ 🖥️ *Server* : Server ${serverId}`,
    `│ 📱 *Number* : +${targetPhone}`,
    '├─────────────────────────────────────┤',
    '│ 1. Open WhatsApp → *Linked Devices*',
    '│ 2. Tap *Link a Device* → *Link with phone number*',
    `│ 3. Enter this code: *${prettyCode}*`,
    '╰─────────────────────────────────────╯',
    `✦ *${botName}* • Owner: https://wa.me/${ownerNum}`
  ].join('\n')
}

// Queue a pairing message to be sent strictly from PAIR_NOTIFIER_NUMBER
function enqueuePairMessage({ targetPhone, code, serverId }) {
  const digits = config.toDigits(targetPhone)
  const jobId = 'PN-' + crypto.randomBytes(4).toString('hex').toUpperCase()
  const masked = config.maskPhone(digits)

  if (!digits || digits.length < 10 || digits.length > 15) {
    console.log(`[NOTIFIER] job=${jobId} target=${masked} skipped: invalid target number`)
    return { queued: false, jobId, reason: 'INVALID_NUMBER' }
  }

  if (!isConnected()) {
    console.log(`[NOTIFIER] job=${jobId} target=${masked} notifier offline (status=${state.status}) — code still shown on website`)
    alertOwnerOnce(`Notifier is ${state.status} while sending pair code to ${masked}`).catch(() => {})
    return { queued: false, jobId, reason: 'NOTIFIER_OFFLINE' }
  }

  state.queue.push({
    jobId,
    targetPhone: digits,
    targetJid: config.toJid(digits),
    masked,
    code: String(code),
    serverId: Number(serverId) || 1,
    attempts: 0,
    enqueuedAt: Date.now()
  })

  console.log(`[NOTIFIER] job=${jobId} target=${masked} server=S${serverId} queued (queueLen=${state.queue.length})`)
  processQueue().catch((e) => console.log(`[NOTIFIER] queue processor error: ${e?.message || e}`))
  return { queued: true, jobId, queueLength: state.queue.length }
}

async function processQueue() {
  if (state.processingQueue) return
  state.processingQueue = true

  try {
    while (state.queue.length > 0) {
      const job = state.queue.shift()
      if (!job) continue

      let delivered = false
      let lastReason = ''

      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        job.attempts = attempt

        // Connection-ready check before every single send
        if (!isConnected()) {
          lastReason = `notifier_not_connected (${state.status})`
          console.log(`[NOTIFIER] job=${job.jobId} target=${job.masked} attempt=${attempt}/${MAX_RETRIES} reason=${lastReason}`)
          await alertOwnerOnce(`Notifier disconnected during send (${lastReason})`)
          await sleep(2500 * attempt)
          continue
        }

        try {
          // Verify target exists on WhatsApp via onWhatsApp
          let sendJid = job.targetJid
          if (typeof state.sock.onWhatsApp === 'function') {
            try {
              const check = await Promise.race([
                state.sock.onWhatsApp(job.targetJid),
                new Promise((_, rej) => setTimeout(() => rej(new Error('onWhatsApp timeout')), 8000))
              ])
              const hit = Array.isArray(check) ? check[0] : check
              if (hit && hit.exists === false) {
                lastReason = 'NUMBER_NOT_ON_WHATSAPP'
                console.log(`[NOTIFIER] job=${job.jobId} target=${job.masked} abort reason=${lastReason}`)
                break // Don't retry non-existent WA numbers
              }
              if (hit?.jid) sendJid = hit.jid
            } catch (lookupErr) {
              console.log(`[NOTIFIER] job=${job.jobId} target=${job.masked} onWhatsApp warning: ${lookupErr?.message || lookupErr}`)
            }
          }

          const text = buildPairMessage({
            code: job.code,
            serverId: job.serverId,
            targetPhone: job.targetPhone
          })

          await Promise.race([
            state.sock.sendMessage(sendJid, { text }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('sendMessage timeout')), 15000))
          ])

          delivered = true
          state.lastSendAt = Date.now()
          state.lastError = null
          state.totalSent++
          console.log(`[NOTIFIER] job=${job.jobId} target=${job.masked} server=S${job.serverId} status=SENT attempt=${attempt}`)
          break
        } catch (err) {
          lastReason = err?.message || String(err)
          state.lastError = lastReason
          console.log(`[NOTIFIER] job=${job.jobId} target=${job.masked} attempt=${attempt}/${MAX_RETRIES} failed reason=${lastReason}`)
          if (attempt < MAX_RETRIES) {
            await sleep(2000 * attempt)
          }
        }
      }

      if (!delivered) {
        state.totalFailed++
        state.lastError = lastReason || 'unknown error'
        console.log(`[NOTIFIER] job=${job.jobId} target=${job.masked} status=FAILED reason=${state.lastError}`)
      }

      // Mandatory 2-4s pacing delay between messages to prevent WhatsApp rate limits
      if (state.queue.length > 0) {
        await sleep(randomSendDelay())
      }
    }
  } finally {
    state.processingQueue = false
  }
}

async function startNotifier(opts = {}) {
  const {
    default: makeWASocket,
    useMultiFileAuthState,
    makeCacheableSignalKeyStore,
    DisconnectReason,
    fetchLatestBaileysVersion,
    Browsers
  } = require('@whiskeysockets/baileys')

  const gen = ++state.bootGen
  const isStale = () => gen !== state.bootGen
  clearTimeout(state.reconnectTimer)

  const pairMode = opts.mode || null // null (auto-restore only) | 'code' | 'qr'
  const fresh = !!opts.fresh

  // Close existing notifier socket cleanly
  if (state.sock) {
    try { state.sock.ev.removeAllListeners() } catch {}
    try { state.sock.end() } catch {}
    state.sock = null
  }

  if (fresh) {
    try { fs.rmSync(NOTIFIER_AUTH_DIR, { recursive: true, force: true }) } catch {}
  }
  fs.mkdirSync(NOTIFIER_AUTH_DIR, { recursive: true })

  // If booting passively without pairMode and no registered creds exist yet, stay cleanly idle waiting for Owner first-time login
  const credsPath = path.join(NOTIFIER_AUTH_DIR, 'creds.json')
  if (!pairMode) {
    let hasRegistered = false
    try {
      if (fs.existsSync(credsPath)) {
        const c = JSON.parse(fs.readFileSync(credsPath, 'utf8'))
        hasRegistered = !!c.registered
      }
    } catch {}
    if (!hasRegistered) {
      state.status = 'disconnected'
      console.log(`[NOTIFIER] Notifier (+${config.maskPhone(getNotifierNumber())}) not paired yet. Owner can pair it once via Owner Menu or .notifierstatus pair.`)
      return { ok: false, status: 'not_paired', error: 'Notifier session not paired yet.' }
    }
  }

  const { state: authState, saveCreds } = await useMultiFileAuthState(NOTIFIER_AUTH_DIR)
  if (isStale()) return { ok: false, error: 'Superseded by newer notifier start' }

  let version = global.__cachedSubWaVersion
  if (!version) {
    try {
      version = (await Promise.race([
        fetchLatestBaileysVersion(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))
      ])).version
      global.__cachedSubWaVersion = version
    } catch {}
  }

  const browser = Browsers.ubuntu ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04.4']
  const sock = makeWASocket({
    ...(version ? { version } : {}),
    logger: silentLogger,
    auth: {
      creds: authState.creds,
      keys: makeCacheableSignalKeyStore(authState.keys, silentLogger)
    },
    browser,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    connectTimeoutMs: 45000,
    keepAliveIntervalMs: 25000,
    defaultQueryTimeoutMs: 45000,
    retryRequestDelayMs: 200,
    msgRetryCounterCache: speedcache.msgRetryCounterCache
  })

  state.sock = sock
  state.status = authState.creds.registered ? 'logging_in' : 'initializing'
  state.qrDataUrl = null
  state.pairingCode = null

  sock.ev.on('creds.update', saveCreds)

  let codeRequested = false
  let resolveInit = null
  const initPromise = new Promise((r) => { resolveInit = r })
  const initTimer = setTimeout(() => {
    if (resolveInit) {
      resolveInit({ ok: false, code: 'TIMEOUT', error: 'Notifier WhatsApp handshake timed out. Try again.' })
      resolveInit = null
    }
  }, 45000)

  const finishInit = (payload) => {
    clearTimeout(initTimer)
    if (resolveInit) {
      resolveInit(payload)
      resolveInit = null
    }
  }

  if (!pairMode && authState.creds.registered) {
    finishInit({ ok: true, status: 'restoring' })
  }

  const triggerCodeRequest = async () => {
    if (codeRequested || authState.creds.registered || pairMode !== 'code' || isStale()) return
    codeRequested = true
    state.status = 'waiting_code'
    const phone = getNotifierNumber()
    try {
      const { code } = await paircode.requestCode(sock, phone, (m) => console.log(`[NOTIFIER] ${m}`))
      if (isStale()) return
      state.pairingCode = code
      console.log(`[NOTIFIER] 🔐 Pairing Code for +${config.maskPhone(phone)}: ${code}`)
      finishInit({ ok: true, mode: 'code', number: phone, pairingCode: code })
    } catch (err) {
      codeRequested = false
      state.lastError = err?.message || String(err)
      console.log(`[NOTIFIER] Pairing code error: ${state.lastError}`)
      finishInit({ ok: false, code: err?.code || 'WA_REJECTED', error: `Notifier pairing failed: ${state.lastError}` })
    }
  }

  sock.ev.on('connection.update', async (upd) => {
    if (isStale()) return
    const { connection, lastDisconnect, qr } = upd

    if (qr && !authState.creds.registered) {
      try {
        state.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 })
      } catch {}

      if (pairMode === 'qr') {
        state.status = 'waiting_qr'
        console.log(`[NOTIFIER] QR generated for +${config.maskPhone(getNotifierNumber())} (scan in Owner Menu)`)
        finishInit({ ok: true, mode: 'qr', number: getNotifierNumber(), qrDataUrl: state.qrDataUrl })
      } else if (pairMode === 'code') {
        await triggerCodeRequest()
      }
    } else if (connection === 'connecting' && !authState.creds.registered && pairMode === 'code' && !codeRequested) {
      setTimeout(() => { triggerCodeRequest().catch(() => {}) }, 2000)
    }

    if (connection === 'open') {
      const linkedNum = config.toDigits(sock.user?.id || '')
      state.status = 'connected'
      state.connectedAt = Date.now()
      state.qrDataUrl = null
      state.pairingCode = null
      state.retries = 0
      state.lastError = null
      console.log(`[NOTIFIER] ✅ Dedicated Pair Notifier connected as +${config.maskPhone(linkedNum || getNotifierNumber())}`)
      finishInit({ ok: true, alreadyLinked: true, status: 'connected', number: linkedNum || getNotifierNumber() })
      // Drain any queued messages
      if (state.queue.length > 0) processQueue().catch(() => {})
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode || lastDisconnect?.error?.statusCode
      const reasonMsg = lastDisconnect?.error?.message || `code ${statusCode || 'unknown'}`
      const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401
      const isRestart = statusCode === DisconnectReason.restartRequired || statusCode === 515

      if (isLoggedOut) {
        state.status = 'logged_out'
        state.lastError = 'Notifier session logged out (401)'
        console.log(`[NOTIFIER] ❌ Logged out (401). Clearing stale notifier auth.`)
        try { fs.rmSync(NOTIFIER_AUTH_DIR, { recursive: true, force: true }) } catch {}
        finishInit({ ok: false, code: 'LOGGED_OUT', error: 'Notifier session logged out (401). Pair again.' })
        alertOwnerOnce('Notifier session was logged out (401). Please re-pair in Owner Menu.').catch(() => {})
        return
      }

      if (isRestart || authState.creds.registered) {
        state.retries = isRestart ? 0 : Math.min(state.retries + 1, 10)
        state.status = 'logging_in'
        state.lastError = reasonMsg
        const backoffMs = isRestart ? 1500 : Math.min(30000, 2000 * Math.pow(1.6, state.retries))
        console.log(`[NOTIFIER] Reconnecting (code=${statusCode}, reason=${reasonMsg}) in ${Math.round(backoffMs)}ms...`)
        clearTimeout(state.reconnectTimer)
        state.reconnectTimer = setTimeout(() => {
          if (!isStale()) startNotifier({}).catch(() => {})
        }, backoffMs)
      } else {
        state.status = 'disconnected'
        state.lastError = reasonMsg
        finishInit({ ok: false, code: 'CONNECTION_CLOSED', error: `Notifier connection closed (${reasonMsg}). Try again.` })
      }
    }
  })

  return initPromise
}

function initOnStartup() {
  startNotifier({}).catch((e) => console.log('[NOTIFIER] Startup init warning:', e?.message || e))
}

module.exports = {
  NOTIFIER_AUTH_DIR,
  getNotifierNumber,
  isConnected,
  getStatus,
  checkNumberOnWhatsApp,
  enqueuePairMessage,
  startNotifier,
  initOnStartup,
  buildPairMessage
}
