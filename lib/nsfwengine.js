// cr: Abdul MD
// lib/nsfwengine.js — Hardened 18+ Video Search & yt-dlp/ffmpeg Downloader Engine
// Covers strict hostname validation, 18+ gate, cooldown/daily limits, concurrency queue,
// keyword/user blocklists, tmp cleanup, privacy-safe logging, compression, and error handling.
'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const net = require('net')
const axios = require('axios')
const cheerio = require('cheerio')
const { spawn } = require('child_process')

const config = require('../config.js')
const xcfg = require('./xvideocfg.js')
const ytdlp = require('./ytdlp.js')
const ffm = require('./ffm.js')
const jstore = require('./jstore.js')

const consentStore = jstore.open('nsfw_consent', { accepted: {} })
const usageStore = jstore.open('nsfw_usage', { daily: {} })

const ROOT_DIR = path.join(__dirname, '..')
const TMP_ROOT = path.join(ROOT_DIR, 'tmp')
const TEMP_ROOT = path.join(ROOT_DIR, 'temp')
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const PH_COOKIE = 'accessAgeDisclaimerPH=1; accessAgeDisclaimerUK=1; age_verified=1; platform=pc'
const XV_COOKIE = 'age_verified=1; platform=pc'

const HARD_TIMEOUT_MS = 5 * 60 * 1000 // 5 minutes hard overall download timeout
const WA_SAFE_VIDEO_MB = 62 // Compress/document fallback threshold for WhatsApp stability
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'fbclid', 'gclid', 'yclid', 'mc_cid', 'mc_eid', 'ref', 'referrer', 'src', 'from', 'share', 'si'
])

const ALLOWED_SITES = {
  xvideos: {
    label: 'XVideos',
    rootDomain: 'xvideos.com',
    cmdExample: '.xvideos https://www.xvideos.com/video...  OR  .xv <search keyword>'
  },
  pornhub: {
    label: 'Pornhub',
    rootDomain: 'pornhub.com',
    cmdExample: '.pornhub https://www.pornhub.com/view_video.php?viewkey=...  OR  .ph <search keyword>'
  }
}

// Runtime in-memory state (cooldowns, pending 18+ prompt, pending search selection, concurrency queue)
const lastUseMap = new Map()      // userId -> timestamp
const pendingSearchMap = new Map() // `${chat}:${userId}` -> { site, results, createdAt }
const pendingGateMap = new Map()   // `${chat}:${userId}` -> { site, input, command, createdAt }
const downloadQueue = []
let activeDownloads = 0
let lastOwnerAlertAt = 0

function getCfg() {
  const n = global.nsfw || config.nsfw || {}
  return {
    MAX_SIZE_MB: Number(global.MAX_SIZE_MB || n.MAX_SIZE_MB || 900),
    MAX_DURATION_MIN: Number(global.MAX_DURATION_MIN || n.MAX_DURATION_MIN || 30),
    COOLDOWN_SEC: Number(n.COOLDOWN_SEC || 60),
    DAILY_LIMIT: Number(n.DAILY_LIMIT || 10),
    MAX_CONCURRENT: Math.max(1, Number(n.MAX_CONCURRENT || 2)),
    BANNED_USERS: Array.isArray(n.BANNED_USERS) ? n.BANNED_USERS.map((x) => config.toDigits(x)).filter(Boolean) : [],
    BANNED_KEYWORDS: Array.isArray(n.BANNED_KEYWORDS) ? n.BANNED_KEYWORDS.map((x) => String(x).toLowerCase()).filter(Boolean) : []
  }
}

function userKey(sender, msg) {
  const k = msg?.key || {}
  for (const c of [k.participantPn, k.senderPn, k.remoteJidAlt, k.participantAlt, k.participant_pn, sender]) {
    if (c && !String(c).endsWith('@lid')) {
      const d = config.toDigits(c)
      if (d) return d
    }
  }
  return config.toDigits(sender) || String(sender || 'unknown')
}

function todayKey() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' })
}

// Privacy-safe server log: ONLY jobId, host, result, masked user id (NEVER full URL or search query)
function safeLog(jobId, host, result, uid, extra = '') {
  console.log(`[NSFW] job=${jobId} host=${host || '-'} user=${config.maskPhone(uid)} result=${result}${extra ? ' ' + extra : ''}`)
}

async function alertOwner(sock, message) {
  const now = Date.now()
  if ((now - lastOwnerAlertAt) < 10 * 60 * 1000) return
  lastOwnerAlertAt = now
  const activeSock = sock || global.sock
  if (activeSock && typeof activeSock.sendMessage === 'function') {
    await activeSock.sendMessage(config.OWNER_JID, {
      text: `⚠️ *NSFW Downloader Owner Alert*\n${message}`
    }).catch(() => {})
  }
}

// ============================================================================
// 1. STRICT URL VALIDATION & NORMALIZATION (Section 5.2)
// ============================================================================

function isPrivateOrLoopbackIp(host) {
  const clean = String(host || '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!clean) return true
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local')) return true
  const ipVer = net.isIP(clean)
  if (ipVer === 4) return true // Reject ALL raw IPv4 addresses (public or private)
  if (ipVer === 6) return true // Reject ALL raw IPv6 addresses
  return false
}

function validateAndNormalizeUrl(rawInput, expectedSite) {
  const raw = String(rawInput || '').trim()
  if (!raw) return { ok: false, error: 'Empty URL' }

  // Reject shell metacharacters, newlines, control characters
  if (/[\x00-\x1f\x7f\s`$|;&<>\\]/.test(raw)) {
    return { ok: false, error: 'Invalid or unsupported URL.' }
  }

  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, error: 'Invalid or unsupported URL.' }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Invalid or unsupported URL (only http/https links are allowed).' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Invalid or unsupported URL.' }
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (isPrivateOrLoopbackIp(host)) {
    return { ok: false, error: 'Invalid or unsupported URL.' }
  }

  const siteInfo = ALLOWED_SITES[expectedSite]
  if (!siteInfo) {
    return { ok: false, error: 'Unsupported site.' }
  }

  // Exact parsed hostname match (rejects xvideos.com.evil.com, evil-pornhub.com, etc.)
  const root = siteInfo.rootDomain
  if (host !== root && !host.endsWith(`.${root}`)) {
    return {
      ok: false,
      error: `Invalid or unsupported URL. Only ${root} links are accepted for this command.`
    }
  }

  // Reject playlists, channels, profiles, pornstars pages
  const p = parsed.pathname.toLowerCase()
  if (/\/(playlist|playlists|channels|channel|profiles|pornstar|model|amateur|user|users)\b/.test(p) || parsed.searchParams.has('pkey')) {
    return { ok: false, error: 'Playlists and channels are not supported. Send a single video link.' }
  }

  // Normalize embed URLs on Pornhub -> standard view_video.php
  if (expectedSite === 'pornhub') {
    const emb = parsed.pathname.match(/^\/embed\/([a-z0-9_-]+)/i)
    if (emb) {
      parsed.pathname = '/view_video.php'
      parsed.search = `?viewkey=${emb[1]}`
    }
  }

  // Strip tracking parameters & hash
  for (const key of [...parsed.searchParams.keys()]) {
    const low = key.toLowerCase()
    if (TRACKING_PARAMS.has(low) || low.startsWith('utm_')) {
      parsed.searchParams.delete(key)
    }
  }
  parsed.hash = ''
  parsed.protocol = 'https:'

  return { ok: true, url: parsed.toString(), host }
}

function looksLikeUrl(input) {
  const s = String(input || '').trim()
  return /^(?:https?:\/\/|ftp:\/\/|file:\/\/|javascript:|data:|www\.)/i.test(s) || /^[^\s]+\.(com|org|net|io|xyz|ru|de|uk|tv|me)\//i.test(s)
}

// ============================================================================
// 2. SAFEGUARDS: 18+ GATE, BLOCKLIST, COOLDOWN, DAILY LIMIT, QUEUE (Section 5.6)
// ============================================================================

function hasAccepted18Plus(uid) {
  return !!consentStore.data.accepted?.[uid]
}

function accept18Plus(uid) {
  if (!consentStore.data.accepted) consentStore.data.accepted = {}
  consentStore.data.accepted[uid] = Date.now()
  consentStore.save()
}

function containsBannedKeyword(text, cfg) {
  const low = String(text || '').toLowerCase()
  for (const kw of cfg.BANNED_KEYWORDS) {
    if (!kw) continue
    // Word-boundary check for short terms like 'cp'
    if (kw.length <= 3) {
      const re = new RegExp(`(^|[^a-z0-9])${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i')
      if (re.test(low)) return true
    } else if (low.includes(kw)) {
      return true
    }
  }
  return false
}

function checkSafeguards({ from, uid, isGroup, isOwner, input }) {
  const cfg = getCfg()

  // 1. Group & global owner toggle check
  const toggle = xcfg.isAllowed(from, isGroup, isOwner)
  if (!toggle.ok) {
    return { ok: false, reason: toggle.reason }
  }

  // 2. Banned user check (owner exempt)
  if (!isOwner && cfg.BANNED_USERS.includes(uid)) {
    return { ok: false, reason: 'You are blocked from using these commands.' }
  }

  // 3. Banned keyword check (always enforced)
  if (containsBannedKeyword(input, cfg)) {
    return { ok: false, reason: 'This search or link contains blocked keywords and is not allowed.' }
  }

  // 4. 18+ Age Consent Gate
  if (!hasAccepted18Plus(uid)) {
    return {
      ok: false,
      needConsent: true,
      reason: 'These commands contain adult content for 18+ only. Reply YES, I AM 18+ to continue.'
    }
  }

  // 5. Per-user cooldown (60s) & daily limit (10/day) — Owner exempt
  if (!isOwner) {
    const prev = lastUseMap.get(uid) || 0
    const elapsedSec = Math.floor((Date.now() - prev) / 1000)
    if (elapsedSec < cfg.COOLDOWN_SEC) {
      const wait = cfg.COOLDOWN_SEC - elapsedSec
      return { ok: false, reason: `Please wait ${wait} seconds before your next request.` }
    }

    const day = todayKey()
    if (!usageStore.data.daily) usageStore.data.daily = {}
    const rec = usageStore.data.daily[uid]
    const usedToday = (rec && rec.day === day) ? (rec.count || 0) : 0
    if (usedToday >= cfg.DAILY_LIMIT) {
      return { ok: false, reason: `Daily limit reached (${cfg.DAILY_LIMIT}/${cfg.DAILY_LIMIT}). Try again tomorrow.` }
    }
  }

  return { ok: true }
}

function recordUsage(uid, isOwner) {
  if (isOwner) return
  lastUseMap.set(uid, Date.now())
  if (lastUseMap.size > 5000) lastUseMap.clear()
  const day = todayKey()
  if (!usageStore.data.daily) usageStore.data.daily = {}
  const rec = usageStore.data.daily[uid]
  const count = (rec && rec.day === day) ? (rec.count || 0) + 1 : 1
  usageStore.data.daily[uid] = { day, count }
  usageStore.save()
}

// Global concurrency queue (default max 2 simultaneous downloads)
async function acquireDownloadSlot(onQueued) {
  const maxConc = getCfg().MAX_CONCURRENT
  if (activeDownloads < maxConc) {
    activeDownloads++
    return () => releaseDownloadSlot()
  }

  const pos = downloadQueue.length + 1
  if (typeof onQueued === 'function') {
    await onQueued(pos).catch(() => {})
  }
  await new Promise((resolve) => downloadQueue.push(resolve))
  activeDownloads++
  return () => releaseDownloadSlot()
}

function releaseDownloadSlot() {
  activeDownloads = Math.max(0, activeDownloads - 1)
  const next = downloadQueue.shift()
  if (next) next()
}

// ============================================================================
// 3. SEARCH (TOP 5 NUMBERED RESULTS — NO AUTO-DOWNLOAD)
// ============================================================================

async function searchSite(site, query) {
  const q = String(query || '').trim()
  if (site === 'xvideos') {
    const searchUrl = `https://www.xvideos.com/?k=${encodeURIComponent(q)}`
    const { data } = await axios.get(searchUrl, {
      headers: {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': 'https://www.xvideos.com/',
        'Cookie': XV_COOKIE
      },
      timeout: 15000,
      maxRedirects: 5
    })
    const $ = cheerio.load(String(data || ''))
    const items = []
    const seen = new Set()
    $('div.thumb-block').each((_, el) => {
      if (items.length >= 5) return false
      const a = $(el).find('p.title a, div.thumb-under a[href*="/video"], a[href*="/video"]').first()
      const href = a.attr('href')
      if (!href || !/\/video/i.test(href)) return
      const fullUrl = href.startsWith('http') ? href : `https://www.xvideos.com${href.startsWith('/') ? '' : '/'}${href}`
      const v = validateAndNormalizeUrl(fullUrl, 'xvideos')
      if (!v.ok || seen.has(v.url)) return
      seen.add(v.url)

      const title = (a.attr('title') || a.text() || $(el).find('img').first().attr('alt') || 'XVideos Video').replace(/\s+/g, ' ').trim()
      const duration = $(el).find('span.duration, .duration').first().text().trim() || '?'
      const img = $(el).find('img').first()
      const thumb = img.attr('data-src') || img.attr('src') || null
      items.push({ title, duration, url: v.url, thumb })
    })
    return items
  }

  if (site === 'pornhub') {
    const searchUrl = `https://www.pornhub.com/video/search?search=${encodeURIComponent(q)}`
    const { data } = await axios.get(searchUrl, {
      headers: {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': 'https://www.pornhub.com/',
        'Cookie': PH_COOKIE
      },
      timeout: 15000,
      maxRedirects: 5
    })
    const $ = cheerio.load(String(data || ''))
    const items = []
    const seen = new Set()
    $('li.pcVideoListItem, div.videoblock, li[data-video-vkey]').each((_, el) => {
      if (items.length >= 5) return false
      const a = $(el).find('a[href*="view_video.php?viewkey="]').first()
      const href = a.attr('href')
      if (!href || !href.includes('viewkey=')) return
      const fullUrl = href.startsWith('http') ? href : `https://www.pornhub.com${href.startsWith('/') ? '' : '/'}${href}`
      const v = validateAndNormalizeUrl(fullUrl, 'pornhub')
      if (!v.ok || seen.has(v.url)) return
      seen.add(v.url)

      const title = (
        a.attr('title') ||
        $(el).find('span.title a, .title a').first().text() ||
        $(el).find('img').first().attr('alt') ||
        'Pornhub Video'
      ).replace(/\s+/g, ' ').trim()
      const duration = $(el).find('var.duration, .duration').first().text().trim() || '?'
      const img = $(el).find('img').first()
      const thumb = img.attr('data-mediabook') || img.attr('data-src') || img.attr('data-thumb_url') || img.attr('src') || null
      items.push({ title, duration, url: v.url, thumb })
    })
    return items
  }

  return []
}

// ============================================================================
// 4. SAFE SPAWN HELPERS FOR yt-dlp & ffmpeg (NO SHELL STRINGS EVER!)
// ============================================================================

function spawnArray(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => {
      if (out.length < 4 * 1024 * 1024) out += d.toString('utf8')
    })
    p.stderr.on('data', (d) => {
      err = (err + d.toString('utf8')).slice(-8000)
    })
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL') } catch {}
      reject(Object.assign(new Error('Download timed out (5 min limit).'), { code: 'TIMEOUT', stderr: err }))
    }, timeoutMs)

    p.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ out, err })
      else reject(Object.assign(new Error(`Process exited with code ${code}`), { code, stderr: err, stdout: out }))
    })
  })
}

function classifyYtDlpError(err) {
  const s = `${err?.stderr || ''}\n${err?.stdout || ''}\n${err?.message || ''}`
  if (err?.code === 'TIMEOUT') {
    return { userMsg: 'Download timed out. Try a shorter video or try again later.', retryable: true }
  }
  if (/ENOSPC|No space left on device/i.test(s)) {
    return { userMsg: 'Server storage is temporarily full. Owner has been notified.', notifyOwner: 'Disk full (ENOSPC) during NSFW video download.' }
  }
  if (/HTTP Error 429|Too Many Requests/i.test(s)) {
    return { userMsg: 'Server rate-limited (HTTP 429). Please try again in a few minutes.', retryable: true }
  }
  if (/private video|members?[- ]only|premium|paid|paywall|login required|sign in/i.test(s)) {
    return { userMsg: 'This video is private or premium-only and cannot be downloaded.' }
  }
  if (/removed|deleted|not found|HTTP Error 404|HTTP Error 410|video unavailable|no longer available/i.test(s)) {
    return { userMsg: 'This video was removed or is unavailable.' }
  }
  if (/geo|not available in your country|blocked in your|age[- ]?verification|confirm your age/i.test(s)) {
    return { userMsg: 'This video is geo-blocked or behind an age verification wall.' }
  }
  if (/Unable to extract|Unsupported URL|extractor|failed to parse|JSONDecodeError/i.test(s)) {
    return {
      userMsg: 'Video extractor failed (yt-dlp may be outdated). Owner has been notified to run .ytdlp update.',
      notifyOwner: 'yt-dlp extractor failed on NSFW site. Please run `.ytdlp update`.'
    }
  }
  if (/File is larger than max-filesize|max-filesize/i.test(s)) {
    return { userMsg: `Video exceeds the maximum allowed size (${getCfg().MAX_SIZE_MB} MB).` }
  }
  if (/timed out|Connection reset|ECONNRESET|ETIMEDOUT|Temporary failure in name resolution/i.test(s)) {
    return { userMsg: 'Network timeout while fetching the video. Please try again.', retryable: true }
  }
  return { userMsg: 'Failed to download this video. Please try another link.' }
}

async function runYtDlpWithBackoff(bin, args, timeoutMs) {
  let lastErr = null
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await spawnArray(bin.cmd, [...bin.pre, ...args], timeoutMs)
    } catch (err) {
      lastErr = err
      const info = classifyYtDlpError(err)
      if (!info.retryable || attempt === 2) throw err
      await new Promise((r) => setTimeout(r, 2500 * attempt))
    }
  }
  throw lastErr
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

async function compressWithFfmpeg(inFile, outFile, targetHeight = 360) {
  let ffBin
  try {
    ffBin = ffm.resolveBin('ffmpeg')
  } catch {
    throw Object.assign(new Error('ffmpeg binary missing'), { code: 'NO_FFMPEG' })
  }
  const args = [
    '-y',
    '-i', inFile,
    '-c:v', 'libx264',
    '-crf', '28',
    '-preset', 'veryfast',
    '-pix_fmt', 'yuv420p',
    '-vf', `scale=-2:'min(${targetHeight},ih)'`,
    '-c:a', 'aac',
    '-b:a', '96k',
    '-movflags', '+faststart',
    outFile
  ]
  await spawnArray(ffBin, args, 240000)
  if (!fs.existsSync(outFile) || fs.statSync(outFile).size < 10000) {
    throw new Error('Compression produced an empty file.')
  }
  return outFile
}

// ============================================================================
// 5. STATUS MESSAGE UPDATER (Major Steps Only — No Spam)
// ============================================================================

async function createStatusUpdater(sock, from, msg) {
  const rawSend = sock.__rawSend || sock.sendMessage.bind(sock)
  let sentKey = null
  try {
    const sent = await rawSend(from, { text: 'Downloading... please wait' }, { quoted: msg })
    sentKey = sent?.key || null
  } catch {}

  const update = async (text) => {
    if (!sentKey) return
    try {
      await rawSend(from, { text, edit: sentKey })
    } catch {}
  }
  return { update }
}

// ============================================================================
// 6. MAIN DOWNLOAD PIPELINE (Step 1: --dump-json -> Step 2: download -> Compress -> Send -> Cleanup)
// ============================================================================

async function executeDownload({ sock, msg, from, uid, isOwner, site, normalizedUrl, host }) {
  const cfg = getCfg()
  const jobId = 'NSFW-' + crypto.randomBytes(4).toString('hex').toUpperCase()
  const jobDir = path.join(TMP_ROOT, jobId)
  const rawSend = sock.__rawSend || sock.sendMessage.bind(sock)

  // Immediate reply as required by 5.5
  const status = await createStatusUpdater(sock, from, msg)

  const release = await acquireDownloadSlot(async (pos) => {
    await status.update(`Queued (position #${pos})... please wait`)
  })

  try {
    fs.mkdirSync(jobDir, { recursive: true })
    const bin = await ytdlp.ensure()

    // Step 1: Metadata inspection via --dump-json --no-playlist
    await status.update('Fetching video info...')
    let meta
    try {
      const metaRes = await runYtDlpWithBackoff(bin, [
        '--dump-json',
        '--no-playlist',
        '--no-warnings',
        '--socket-timeout', '15',
        '--retries', '3',
        '--',
        normalizedUrl
      ], 45000)
      const jsonLine = metaRes.out.trim().split('\n').filter((l) => l.trim().startsWith('{')).pop()
      meta = jsonLine ? JSON.parse(jsonLine) : null
    } catch (err) {
      const classified = classifyYtDlpError(err)
      safeLog(jobId, host, 'META_FAIL', uid, `err=${(err?.message || '').slice(0, 80)}`)
      console.error(`[NSFW:${jobId}] metadata error:`, err?.stderr || err?.message || err)
      if (classified.notifyOwner) alertOwner(sock, classified.notifyOwner).catch(() => {})
      await status.update(`❌ ${classified.userMsg}`)
      return
    }

    if (!meta || typeof meta !== 'object') {
      safeLog(jobId, host, 'NO_META', uid)
      await status.update('❌ Could not fetch video info. Video may be removed or blocked.')
      return
    }

    if (meta._type === 'playlist' || meta._type === 'multi_video') {
      safeLog(jobId, host, 'REJECT_PLAYLIST', uid)
      await status.update('❌ Playlists and channels are not supported. Send a single video URL.')
      return
    }

    const title = String(meta.title || `${ALLOWED_SITES[site].label} Video`).replace(/\s+/g, ' ').trim().slice(0, 140)
    const durationSec = Number(meta.duration || 0)
    const maxDurSec = cfg.MAX_DURATION_MIN * 60

    if (containsBannedKeyword(title, cfg)) {
      safeLog(jobId, host, 'BANNED_KEYWORD_META', uid)
      await status.update('❌ This video is blocked by safety filters.')
      return
    }

    if (durationSec > 0 && durationSec > maxDurSec) {
      safeLog(jobId, host, 'TOO_LONG', uid, `dur=${durationSec}s`)
      await status.update(`❌ Video too long (${fmtDuration(durationSec)}). Maximum allowed duration is ${cfg.MAX_DURATION_MIN} minutes.`)
      return
    }

    // Step 2: Download single video into tmp/<jobId>/
    await status.update('Downloading...')
    const formatSelector =
      'bv*[height<=480][vcodec^=avc1][ext=mp4]+ba[acodec^=mp4a][ext=m4a]/' +
      'b[height<=480][ext=mp4]/' +
      'bv*[height<=480]+ba/' +
      'bv*[height<=360]+ba/b[height<=360]/' +
      'bv*[height<=240]+ba/b[height<=240]/' +
      'best[ext=mp4]/best'

    const outTemplate = path.join(jobDir, 'video.%(ext)s')
    try {
      await runYtDlpWithBackoff(bin, [
        '--no-playlist',
        '--no-warnings',
        '--no-mtime',
        '--socket-timeout', '15',
        '--retries', '3',
        '--fragment-retries', '3',
        '--concurrent-fragments', '4',
        '--max-filesize', `${cfg.MAX_SIZE_MB}M`,
        '-f', formatSelector,
        '--merge-output-format', 'mp4',
        '-o', outTemplate,
        '--',
        normalizedUrl
      ], HARD_TIMEOUT_MS)
    } catch (err) {
      const classified = classifyYtDlpError(err)
      safeLog(jobId, host, 'DL_FAIL', uid)
      console.error(`[NSFW:${jobId}] download error:`, err?.stderr || err?.message || err)
      if (classified.notifyOwner) alertOwner(sock, classified.notifyOwner).catch(() => {})
      await status.update(`❌ ${classified.userMsg}`)
      return
    }

    const files = fs.readdirSync(jobDir)
      .filter((f) => /\.(mp4|mkv|webm|mov)$/i.test(f))
      .map((f) => path.join(jobDir, f))
      .filter((f) => fs.statSync(f).size > 10000)

    let videoFile = files.find((f) => f.toLowerCase().endsWith('.mp4')) || files[0]
    if (!videoFile) {
      safeLog(jobId, host, 'NO_FILE', uid)
      await status.update('❌ Download completed but no playable video file was produced.')
      return
    }

    let sizeBytes = fs.statSync(videoFile).size
    let sizeMB = sizeBytes / (1024 * 1024)
    const maxBytes = cfg.MAX_SIZE_MB * 1024 * 1024

    // Step 3: Re-encode with ffmpeg if over MAX_SIZE_MB or not mp4 or over WhatsApp safe size when compressible
    const needsCompression = sizeBytes > maxBytes || !videoFile.toLowerCase().endsWith('.mp4')
    if (needsCompression) {
      await status.update('Compressing...')
      let compressedFile = path.join(jobDir, 'compressed_360.mp4')
      try {
        await compressWithFfmpeg(videoFile, compressedFile, 360)
        videoFile = compressedFile
        sizeBytes = fs.statSync(videoFile).size
        sizeMB = sizeBytes / (1024 * 1024)

        // If still over MAX_SIZE_MB, try 240p
        if (sizeBytes > maxBytes) {
          const compressed240 = path.join(jobDir, 'compressed_240.mp4')
          await compressWithFfmpeg(videoFile, compressed240, 240)
          videoFile = compressed240
          sizeBytes = fs.statSync(videoFile).size
          sizeMB = sizeBytes / (1024 * 1024)
        }
      } catch (err) {
        console.error(`[NSFW:${jobId}] ffmpeg compression error:`, err?.stderr || err?.message || err)
        if (err?.code === 'NO_FFMPEG' || /ENOENT/i.test(err?.message || '')) {
          alertOwner(sock, 'ffmpeg is missing on server during NSFW compression.').catch(() => {})
        }
        if (sizeBytes > maxBytes) {
          safeLog(jobId, host, 'TOO_LARGE_NO_FFMPEG', uid, `mb=${sizeMB.toFixed(1)}`)
          await status.update(`⚠️ *Video too large to send*\n▸ *Title:* ${title}\n▸ *Duration:* ${fmtDuration(durationSec)}\n▸ *Size:* ${sizeMB.toFixed(1)} MB (limit: ${cfg.MAX_SIZE_MB} MB)`)
          return
        }
      }
    }

    if (sizeBytes > maxBytes) {
      safeLog(jobId, host, 'TOO_LARGE', uid, `mb=${sizeMB.toFixed(1)}`)
      await status.update(`⚠️ *Video too large even after compression*\n▸ *Title:* ${title}\n▸ *Duration:* ${fmtDuration(durationSec)}\n▸ *Size:* ${sizeMB.toFixed(1)} MB (limit: ${cfg.MAX_SIZE_MB} MB)`)
      return
    }

    // Step 4: Send on WhatsApp (retry once as video, then fall back to document)
    await status.update('Sending...')
    const buf = fs.readFileSync(videoFile)
    const cleanName = (title.replace(/[^a-z0-9 _-]+/gi, '').trim().replace(/\s+/g, '_').slice(0, 40) || 'video') + '.mp4'
    const caption = `${title}\n⏱️ ${fmtDuration(durationSec)} • 📦 ${sizeMB.toFixed(1)} MB`

    let sentOk = false
    const trySendVideo = async () => {
      await rawSend(from, { video: buf, mimetype: 'video/mp4', caption }, { quoted: msg })
    }
    const trySendDoc = async () => {
      await rawSend(from, { document: buf, mimetype: 'video/mp4', fileName: cleanName, caption }, { quoted: msg })
    }

    if (sizeMB <= WA_SAFE_VIDEO_MB) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await trySendVideo()
          sentOk = true
          break
        } catch (err) {
          console.error(`[NSFW:${jobId}] WA video upload attempt ${attempt} failed:`, err?.message || err)
          if (attempt === 1) await new Promise((r) => setTimeout(r, 1500))
        }
      }
    }

    if (!sentOk) {
      try {
        await trySendDoc()
        sentOk = true
      } catch (err) {
        console.error(`[NSFW:${jobId}] WA document fallback failed:`, err?.message || err)
      }
    }

    if (!sentOk) {
      safeLog(jobId, host, 'WA_UPLOAD_FAIL', uid, `mb=${sizeMB.toFixed(1)}`)
      await status.update(`⚠️ *WhatsApp rejected upload (file may exceed WhatsApp media limit)*\n▸ *Title:* ${title}\n▸ *Duration:* ${fmtDuration(durationSec)}\n▸ *Size:* ${sizeMB.toFixed(1)} MB`)
      return
    }

    recordUsage(uid, isOwner)
    safeLog(jobId, host, 'OK', uid, `mb=${sizeMB.toFixed(1)}`)
    await status.update(`✅ Sent: *${title}* (${sizeMB.toFixed(1)} MB)`)
  } catch (err) {
    safeLog(jobId, host, 'UNEXPECTED_ERR', uid)
    console.error(`[NSFW:${jobId}] unexpected error:`, err)
    await status.update('❌ Something went wrong while processing this video. Please try again.')
  } finally {
    // Always delete temporary job files — never keep or forward NSFW media
    try { fs.rmSync(jobDir, { recursive: true, force: true }) } catch {}
    release()
  }
}

// ============================================================================
// 7. COMMAND ENTRYPOINT (URL Download vs Top-5 Search Selection)
// ============================================================================

async function handleCommand(site, ctx) {
  const { sock, msg, from, sender, text, prefix, command, reply, isGroup, isOwner } = ctx
  const p = prefix || '.'
  const siteInfo = ALLOWED_SITES[site]
  const uid = userKey(sender, msg)
  const rawInput = String(text || '').trim()

  // No argument -> usage + example
  if (!rawInput) {
    return reply([
      `🔞 *${siteInfo.label} Downloader (18+ Only)*`,
      '',
      `*Usage:*`,
      `• Download URL: *${p}${command} <${siteInfo.rootDomain} video URL>*`,
      `• Search Top 5: *${p}${command} <search keyword>*`,
      '',
      `*Example:*`,
      `▸ ${siteInfo.cmdExample}`
    ].join('\n'))
  }

  // Run all safeguards (group toggle, global toggle, banned user, banned keyword, 18+ gate, cooldown, daily limit)
  const guard = checkSafeguards({ from, uid, isGroup, isOwner, input: rawInput })
  if (!guard.ok) {
    if (guard.needConsent) {
      pendingGateMap.set(`${from}:${uid}`, { site, input: rawInput, command, createdAt: Date.now() })
    }
    return reply(guard.reason)
  }

  // Case A: User provided a URL -> strict hostname validation -> download
  if (looksLikeUrl(rawInput)) {
    const v = validateAndNormalizeUrl(rawInput, site)
    if (!v.ok) {
      safeLog('VAL', 'invalid', 'REJECT_URL', uid)
      return reply(`❌ ${v.error}`)
    }
    return executeDownload({ sock, msg, from, uid, isOwner, site, normalizedUrl: v.url, host: v.host })
  }

  // Case B: User provided a search query -> show Top 5 numbered results (NO auto-download!)
  const jobId = 'SRCH-' + crypto.randomBytes(3).toString('hex').toUpperCase()
  try {
    const results = await searchSite(site, rawInput)
    if (!results.length) {
      safeLog(jobId, siteInfo.rootDomain, 'NO_RESULTS', uid)
      return reply(`❌ No results found on ${siteInfo.label}. Try a different keyword.`)
    }

    pendingSearchMap.set(`${from}:${uid}`, {
      site,
      results,
      createdAt: Date.now()
    })

    const lines = [
      `🔞 *${siteInfo.label} Search Results (Top ${results.length})*`,
      '',
      ...results.map((r, i) => `*${i + 1}.* ${r.title}\n   ⏱️ Duration: ${r.duration}`),
      '',
      `👉 *Reply with a number (1-${results.length}) to download that video.*`
    ]
    const caption = lines.join('\n')

    // Send thumbnail with search results (first result thumbnail)
    let thumbBuf = null
    if (results[0]?.thumb && /^https?:\/\//i.test(results[0].thumb)) {
      try {
        const res = await axios.get(results[0].thumb, {
          responseType: 'arraybuffer',
          timeout: 8000,
          headers: { 'User-Agent': UA }
        })
        const b = Buffer.from(res.data)
        if (b.length > 500) thumbBuf = b
      } catch {}
    }

    const rawSend = sock.__rawSend || sock.sendMessage.bind(sock)
    if (thumbBuf) {
      await rawSend(from, { image: thumbBuf, caption }, { quoted: msg })
    } else {
      await reply(caption)
    }
    safeLog(jobId, siteInfo.rootDomain, `SEARCH_OK(${results.length})`, uid)
  } catch (err) {
    safeLog(jobId, siteInfo.rootDomain, 'SEARCH_ERR', uid)
    console.error(`[NSFW:${jobId}] search error:`, err?.message || err)
    return reply(`❌ Search failed on ${siteInfo.label} (site may be temporarily unreachable or blocked). Try again later or send a direct URL.`)
  }
}

// ============================================================================
// 8. PASSIVE HOOK: 18+ CONSENT REPLY & NUMBERED SEARCH SELECTION (1-5)
// ============================================================================

async function handlePassiveReply(ctx) {
  const { sock, msg, from, sender, body, isGroup, isOwner } = ctx
  const raw = String(body || '').trim()
  if (!raw) return false
  const uid = userKey(sender, msg)
  const key = `${from}:${uid}`

  // 1. Check 18+ age consent reply: "YES, I AM 18+"
  if (/^yes,?\s+i\s+am\s+18\+$/i.test(raw)) {
    accept18Plus(uid)
    const pending = pendingGateMap.get(key)
    pendingGateMap.delete(key)
    const rawSend = sock.__rawSend || sock.sendMessage.bind(sock)
    await rawSend(from, { text: '✅ 18+ confirmation saved. You can now use adult commands.' }, { quoted: msg }).catch(() => {})
    if (pending && (Date.now() - pending.createdAt) < 10 * 60 * 1000) {
      await handleCommand(pending.site, {
        ...ctx,
        text: pending.input,
        command: pending.command,
        reply: (t) => rawSend(from, { text: String(t) }, { quoted: msg })
      })
    }
    return true
  }

  // 2. Check numbered selection (1-5) for recent search results
  if (/^[1-5]$/.test(raw)) {
    const pending = pendingSearchMap.get(key)
    if (!pending) return false
    if ((Date.now() - pending.createdAt) > 10 * 60 * 1000) {
      pendingSearchMap.delete(key)
      return false
    }
    const idx = parseInt(raw, 10) - 1
    const picked = pending.results[idx]
    if (!picked) return false
    pendingSearchMap.delete(key)

    const rawSend = sock.__rawSend || sock.sendMessage.bind(sock)
    const guard = checkSafeguards({ from, uid, isGroup, isOwner, input: picked.title })
    if (!guard.ok) {
      await rawSend(from, { text: guard.reason }, { quoted: msg }).catch(() => {})
      return true
    }

    const v = validateAndNormalizeUrl(picked.url, pending.site)
    if (!v.ok) {
      await rawSend(from, { text: `❌ ${v.error}` }, { quoted: msg }).catch(() => {})
      return true
    }

    await executeDownload({ sock, msg, from, uid, isOwner, site: pending.site, normalizedUrl: v.url, host: v.host })
    return true
  }

  return false
}

// ============================================================================
// 9. STARTUP & PERIODIC CLEANUP OF tmp/ AND temp/ (> 30 MIN OLD)
// ============================================================================

function cleanDirectory(dirPath, maxAgeMs = 0) {
  try {
    if (!fs.existsSync(dirPath)) return 0
    const now = Date.now()
    let removed = 0
    for (const name of fs.readdirSync(dirPath)) {
      if (name === '.gitkeep') continue
      const full = path.join(dirPath, name)
      try {
        const st = fs.statSync(full)
        if (maxAgeMs === 0 || (now - st.mtimeMs) > maxAgeMs) {
          fs.rmSync(full, { recursive: true, force: true })
          removed++
        }
      } catch {}
    }
    return removed
  } catch {
    return 0
  }
}

let cleanupStarted = false
function startTmpCleanup() {
  if (cleanupStarted) return
  cleanupStarted = true
  // Startup full cleanup of tmp/ and temp/
  const r1 = cleanDirectory(TMP_ROOT, 0)
  const r2 = cleanDirectory(TEMP_ROOT, 0)
  if (r1 + r2 > 0) console.log(`[CLEANUP] Startup cleaned ${r1 + r2} stale tmp/temp items`)

  // Periodic cleanup every 10 minutes for files older than 30 minutes
  setInterval(() => {
    const n1 = cleanDirectory(TMP_ROOT, 30 * 60 * 1000)
    const n2 = cleanDirectory(TEMP_ROOT, 30 * 60 * 1000)
    if (n1 + n2 > 0) console.log(`[CLEANUP] Periodic cleaned ${n1 + n2} files older than 30 min`)
    // Also prune expired in-memory search/gate entries
    const now = Date.now()
    for (const [k, v] of pendingSearchMap.entries()) if (now - v.createdAt > 15 * 60 * 1000) pendingSearchMap.delete(k)
    for (const [k, v] of pendingGateMap.entries()) if (now - v.createdAt > 15 * 60 * 1000) pendingGateMap.delete(k)
  }, 10 * 60 * 1000).unref()
}

module.exports = {
  handleCommand,
  handlePassiveReply,
  validateAndNormalizeUrl,
  checkSafeguards,
  hasAccepted18Plus,
  accept18Plus,
  containsBannedKeyword,
  startTmpCleanup,
  cleanDirectory,
  getCfg
}
