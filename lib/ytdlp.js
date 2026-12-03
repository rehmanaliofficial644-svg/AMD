// cr: Abdul MD
// Engine download berbasis yt-dlp (YouTube, Instagram, wagera) baghair server pihak teesra.
// Binary searched mein: config.downloader.ytdlp.path -> ./bin/yt-dlp -> PATH -> python -m yt_dlp.
// Agar abhi nahi maujood hai, automatic downloaded se GitHub Official yt-dlp folder mein ./bin (Linux x64/arm64, Windows, macOS).
const fs = require('fs')
const os = require('os')
const path = require('path')
const axios = require('axios')
const { spawn, spawnSync } = require('child_process')
const config = require('../config')

const BIN_DIR = path.join(__dirname, '..', 'bin')
const COOKIES_FILE = path.join(BIN_DIR, 'cookies.txt')
const PROXY_FILE = path.join(BIN_DIR, 'proxy.txt')

// Istemal karein folder tmp/ bot taake nahi filling /tmp System
const BOT_TMP = path.join(__dirname, '..', 'tmp')
try { require('fs').mkdirSync(BOT_TMP, { recursive: true }) } catch {}

const readTrim = (f) => { try { return fs.readFileSync(f, 'utf8').trim() } catch { return '' } }
const cfg = () => {
  const c = { path: '', cookies: '', proxy: '', autoInstall: true, maxMinutes: 30, ...(config.downloader?.ytdlp || {}) }
  if (!c.cookies && fs.existsSync(COOKIES_FILE)) c.cookies = COOKIES_FILE // uploaded owner ke zariye .ytcookies
  if (!c.proxy) c.proxy = readTrim(PROXY_FILE) // configured owner ke zariye .ytdlp proxy
  return c
}
const maxMB = () => config.downloader?.maxMB || 80
const isTermux = () => /com\.termux/.test(process.env.PREFIX || '')

let resolved // { cmd, pre }
let installing = null
let ffmpegOk
let jsArgs

const hasFfmpeg = () => (ffmpegOk ??= spawnSync('ffmpeg', ['-version']).status === 0)

function assetName() {
  if (isTermux()) return null
  if (process.platform === 'win32') return 'yt-dlp.exe'
  if (process.platform === 'darwin') return 'yt-dlp_macos'
  if (process.platform === 'linux') return process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : process.arch === 'x64' ? 'yt-dlp_linux' : null
  return null
}

const localBin = () => path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')

function works(cmd, pre = []) {
  const r = spawnSync(cmd, [...pre, '--version'], { timeout: 20000, encoding: 'utf8' })
  return r.status === 0 ? String(r.stdout).trim() : null
}

function find() {
  if (resolved) return resolved
  const list = []
  if (cfg().path) list.push({ cmd: cfg().path, pre: [] })
  if (fs.existsSync(localBin())) list.push({ cmd: localBin(), pre: [] })
  list.push({ cmd: 'yt-dlp', pre: [] }, { cmd: 'python3', pre: ['-m', 'yt_dlp'] }, { cmd: 'python', pre: ['-m', 'yt_dlp'] })
  for (const c of list) {
    const v = works(c.cmd, c.pre)
    if (v) return (resolved = { ...c, version: v })
  }
  return null
}

const installHelp = () =>
  isTermux()
    ? 'yt-dlp abhi nahi Installed. Mein Termux run karein:\npkg install python ffmpeg && pip install -U "yt-dlp[default]"'
    : 'yt-dlp abhi nahi Installed aur nahi kar sakte installed automatic mein System ye. Install karein manual: https://github.com/yt-dlp/yt-dlp#installation'

async function install() {
  const asset = assetName()
  if (!asset) throw new Error(installHelp())
  installing ??= (async () => {
    fs.mkdirSync(BIN_DIR, { recursive: true })
    const tmp = `${localBin()}.download`
    const res = await axios.get(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`, {
      responseType: 'arraybuffer',
      timeout: 300000,
      maxRedirects: 8
    })
    fs.writeFileSync(tmp, Buffer.from(res.data))
    fs.chmodSync(tmp, 0o755)
    fs.renameSync(tmp, localBin())
    resolved = null
    const found = find()
    if (!found) throw new Error('File yt-dlp terunduh lekin nahi sakta hai executed mein System ye.')
    return found
  })().finally(() => {
    installing = null
  })
  return installing
}

// Make sure karein yt-dlp Ready. Paigham error ho chuka friendly user.
async function ensure() {
  const f = find()
  if (f) return f
  if (!cfg().autoInstall) throw new Error(installHelp())
  try {
    return await install()
  } catch (err) {
    console.log('[YTDLP] nakaam installing automatic:', err.message)
    throw new Error(err.message.startsWith('yt-dlp') ? err.message : `${installHelp()}\n(Pemasangan automatic nakaam: ${err.code || err.message})`)
  }
}

function jsRuntimeArgs() {
  if (jsArgs) return jsArgs
  if (spawnSync('deno', ['--version']).status === 0) return (jsArgs = [])
  const major = Number(process.versions.node.split('.')[0])
  return (jsArgs = major >= 22 ? ['--js-runtimes', `node:${process.execPath}`] : [])
}

// ---------- antrian: Max 2 Process sekaligus ----------
let active = 0
const waiters = []
async function slot() {
  if (active >= 4) await new Promise((r) => waiters.push(r))
  active++
  return () => {
    active--
    waiters.shift()?.()
  }
}

function exec(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin.cmd, [...bin.pre, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    const timer = setTimeout(() => {
      p.kill('SIGKILL')
      reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT', stderr: err }))
    }, timeoutMs)
    p.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      code === 0 ? resolve({ out, err }) : reject(Object.assign(new Error(`yt-dlp bahir niklein ke sath code ${code}`), { code, stderr: err, stdout: out }))
    })
  })
}

// Tarjuma karein error yt-dlp ban gaya paigham jo sakta hai dipahami user
function explain(e) {
  const s = `${e.stderr || ''}\n${e.stdout || ''}\n${e.message || ''}`
  if (e.code === 'TIMEOUT') return 'Process bohot der ho gayi (se zyada 5 minute). Try karein video jo zyada chota.'
  if (/not a bot|confirm you.?re not a bot|Sign in to confirm/i.test(s))
    return 'YouTube requesting verifikasi login ke liye IP server ye. Owner sakta send kar raha hai cookies ke zariye .ytcookies ya installing proxy ke zariye .ytdlp proxy.'
  if (/does not pass filter|duration/i.test(s) && /filter/i.test(s)) return `Duration video melebihi limit ${cfg().maxMinutes} minute.`
  if (/larger than max-filesize|File is larger/i.test(s)) return `Size file melebihi limit ${maxMB()} MB.`
  if (/Private video|Video unavailable|has been removed|not available|members-only|Join this channel/i.test(s)) return 'Video available nahi hai (privat, deleted, ya dibatasi).'
  if (/age|Sign in to confirm your age/i.test(s) && /confirm your age/i.test(s)) return 'Video dibatasi Age, zaroorat hai cookies Account ke liye mengunduhnya.'
  if (/login required|rate-limit reached|Requested content is not available|empty media response/i.test(s))
    return 'Instagram requesting login. Owner zaroorat filling cookies: config.downloader.ytdlp.cookies (cookies.txt Account Instagram).'
  if (/HTTP Error 429|Too Many Requests/i.test(s)) return 'Bohot zyada hai Request server par. Dobara try karein kuch minute dobara.'
  if (/ffmpeg|ffprobe/i.test(s) && /not found|not installed|Postprocessing/i.test(s)) return 'ffmpeg abhi nahi Installed server par (sudo apt install ffmpeg).'
  if (/Unsupported URL/i.test(s)) return 'Link nahi supported.'
  if (e.code === 'ENOENT') return installHelp()
  console.log('[YTDLP] error nahi known:', s.slice(-600))
  return 'Failed! Download nahi ho saka. Thori der baad dobara try karein, ya make sure karein yt-dlp ho chuka Latest Version (.ytdlp update).'
}

const EXT = { audio: ['mp3', 'm4a', 'opus', 'ogg', 'webm', 'aac'], video: ['mp4', 'mkv', 'webm', 'mov'], image: ['jpg', 'jpeg', 'png', 'webp'] }
const kindOfFile = (f) => {
  const ext = path.extname(f).slice(1).toLowerCase()
  return Object.keys(EXT).find((k) => EXT[k].includes(ext)) || 'video'
}

// opts: { audio, playlist, max } -> { title, files: [{ file, kind, ext }] } (pemanggil mandatory memanggil cleanup())
async function download(url, opts = {}) {
  const bin = await ensure()
  const c = cfg()
  const id = `ytdl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const base = path.join(BOT_TMP, id)
  const ff = hasFfmpeg()

  const H = Number(opts.height) > 0 ? Number(opts.height) : 720
  const format = opts.audio
    ? ff ? ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '128K'] : ['-f', 'bestaudio[ext=m4a]/bestaudio']
    : ff
      ? ['-f', `bv*[height<=${H}][ext=mp4]+ba[ext=m4a]/b[height<=${H}][ext=mp4]/b[ext=mp4]/b`, '--merge-output-format', 'mp4']
      : ['-f', `b[height<=${H}][ext=mp4]/b[ext=mp4]/b`]

  const mkCommon = (format) => [
    opts.playlist ? '--yes-playlist' : '--no-playlist',
    ...(opts.playlist ? ['--playlist-end', String(opts.max || 10)] : []),
    '--no-warnings', '--no-mtime', '--concurrent-fragments', '8', '--buffer-size', '16K', '--socket-timeout', '12', '--retries', '1', '--fragment-retries', '2',
    '--max-filesize', `${maxMB()}M`,
    '--match-filter', `duration<=?${c.maxMinutes * 60}`,
    '--print', 'after_move:%(title)s',
    ...format,
    ...(c.cookies ? ['--cookies', c.cookies] : []),
    ...(c.proxy ? ['--proxy', c.proxy] : []),
    '-o', `${base}-%(autonumber)s.%(ext)s`,
    '--', url
  ]
  // Reserve agar ffmpeg nakaam merging tasveer+awaz: istemal karein ek aliran Ready-istemal karein (ho chuka maujood hai suaranya, baghair join karein)
  const progressive = ['-f', `b[height<=${H}][ext=mp4]/b[ext=mp4]/b`]
  let common = mkCommon(format)
  let triedProgressive = false

  // Waqt YouTube rejected (bot-check), koshish karein kuch Identity klien & paksa IPv4 pehle Surrender
  const isYt = /(^|\/\/|\.)(youtube\.com|youtu\.be)(\/|$)/i.test(url)
  const hasCookies = !!c.cookies && fs.existsSync(c.cookies)
  const strategies = !isYt
    ? [[]]
    : hasCookies
      ? [[], ['--extractor-args', 'youtube:player_client=web_safari,mweb']]
      : [[], ['--extractor-args', 'youtube:player_client=tv,web_safari'], ['--extractor-args', 'youtube:player_client=default,-visionos'], ['--extractor-args', 'youtube:player_client=android_vr,tv']]
  const botCheck = /not a bot|confirm you.?re not a bot|Sign in to confirm/i

  const run = async (extra) => {
    const args = [...(isYt ? ['--force-ipv4'] : []), ...extra, ...common]
    try {
      return await exec(bin, [...jsRuntimeArgs(), ...args], 300000)
    } catch (e) {
      // yt-dlp purana nahi knowing --js-runtimes: repeat karein baghair Option wo
      if (jsRuntimeArgs().length && /no such option|unrecognized arguments|--js-runtimes/i.test(e.stderr || '')) return exec(bin, args, 300000)
      throw e
    }
  }

  const release = await slot()
  let out
  try {
    let lastErr
    for (let i = 0; i < strategies.length; i++) {
      try {
        out = await run(strategies[i])
        lastErr = null
        if (i > 0) console.log(`[YTDLP] kamyab ke sath strategy #${i + 1}: ${strategies[i].join(' ') || 'default'}`)
        break
      } catch (e) {
        lastErr = e
        cleanupBase(id)
        if (!opts.audio && !triedProgressive && /ffmpeg|Postprocessing|Conversion failed|merg/i.test(`${e.stderr || ''}${e.stdout || ''}${e.message || ''}`)) {
          triedProgressive = true
          common = mkCommon(progressive)
          console.log('[YTDLP] join karein tasveer+awaz nakaam (ffmpeg), trying aliran Ready-istemal karein jo ho chuka maujood hai suaranya...')
          i--
          continue
        }
        if (!botCheck.test(`${e.stderr || ''}${e.stdout || ''}`) || i === strategies.length - 1) break
        console.log(`[YTDLP] bot-check par strategy #${i + 1}, trying strategy agla / Next...`)
      }
    }
    if (lastErr) throw lastErr
  } catch (e) {
    cleanupBase(id)
    throw new Error(explain(e))
  } finally {
    release()
  }

  const files = fs
    .readdirSync(BOT_TMP)
    .filter((f) => f.startsWith(id) && !/\.(part|ytdl|temp)$/i.test(f))
    .sort()
    .map((f) => path.join(BOT_TMP, f))
    .filter((f) => fs.statSync(f).size > 0)
  if (!files.length) {
    cleanupBase(id)
    const log = `${out.out}\n${out.err}`
    if (/does not pass filter/i.test(log)) throw new Error(`Duration video melebihi limit ${c.maxMinutes} minute.`)
    if (/larger than max-filesize|File is larger/i.test(log)) throw new Error(`Size file melebihi limit ${maxMB()} MB.`)
    console.log('[YTDLP] khatam baghair file. Log:', log.slice(-400))
    throw new Error('Nahi maujood hai file jo dihasilkan. Koshish karein dobara, ya update karein yt-dlp ke sath .ytdlp update.')
  }
  const title = String(out.out).split('\n').map((s) => s.trim()).find(Boolean) || ''
  return { title, files: files.map((file) => ({ file, kind: kindOfFile(file), ext: path.extname(file).slice(1).toLowerCase() })), cleanup: () => cleanupBase(id) }
}

function cleanupBase(id) {
  try {
    for (const f of fs.readdirSync(BOT_TMP)) if (f.startsWith(id)) fs.rmSync(path.join(BOT_TMP, f), { force: true })
  } catch {}
}

// Summary status ke liye .ytdlp aur Card .play
function status() {
  const f = find()
  return {
    installed: !!f,
    version: f?.version || null,
    canInstall: cfg().autoInstall && !!assetName(),
    ffmpeg: hasFfmpeg(),
    js: jsRuntimeArgs().length ? 'node' : spawnSync('deno', ['--version']).status === 0 ? 'deno' : 'maujood nahi hai',
    cookies: !!cfg().cookies && fs.existsSync(cfg().cookies),
    proxy: !!cfg().proxy
  }
}

async function update() {
  resolved = null
  await install()
  return find()
}

// Uji tez baghair download kar raha: kya yt-dlp sakta hai read karta hai info video (returning unwan)?
async function probe(url) {
  const bin = await ensure()
  const c = cfg()
  const base = ['--no-warnings', '--no-playlist', '--skip-download', '--print', '%(title)s', '--force-ipv4', ...(c.cookies ? ['--cookies', c.cookies] : []), ...(c.proxy ? ['--proxy', c.proxy] : []), '--', url]
  const tries = [[], ['--extractor-args', 'youtube:player_client=tv,web_safari'], ['--extractor-args', 'youtube:player_client=default,-visionos'], ['--extractor-args', 'youtube:player_client=android_vr,tv']]
  const lines = []
  for (const t of tries) {
    try {
      const r = await exec(bin, [...jsRuntimeArgs(), ...t, ...base], 60000)
      lines.push(`${t.join(' ') || 'default'}: OK → ${String(r.out).trim().slice(0, 60)}`)
      return { ok: true, lines }
    } catch (e) {
      lines.push(`${t.join(' ') || 'default'}: ${explain(e).slice(0, 90)}`)
    }
  }
  return { ok: false, lines }
}


// Cut klip se video YouTube: clip(url, startDetik, endDetik) -> { title, duration, file, cleanup }
// (pemanggil mandatory memanggil cleanup()). Istemal hota hai .ytclip. Zaroorat hai ffmpeg (--download-sections).
async function clip(url, start, end, opts = {}) {
  const bin = await ensure()
  const c = cfg()
  if (!hasFfmpeg()) throw new Error('ffmpeg abhi nahi Installed server par (sudo apt install ffmpeg, ya npm i @ffmpeg-installer/ffmpeg).')
  const limit = opts.maxBytes || 64 * 1024 * 1024
  const id = `ytclip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const base = path.join(BOT_TMP, id)
  const net = [...(c.cookies ? ['--cookies', c.cookies] : []), ...(c.proxy ? ['--proxy', c.proxy] : [])]
  const hasCookies = !!c.cookies && fs.existsSync(c.cookies)
  const strategies = hasCookies
    ? [[], ['--extractor-args', 'youtube:player_client=web_safari,mweb']]
    : [[], ['--extractor-args', 'youtube:player_client=tv,web_safari'], ['--extractor-args', 'youtube:player_client=default,-visionos'], ['--extractor-args', 'youtube:player_client=android_vr,tv']]
  const botCheck = /not a bot|confirm you.?re not a bot|Sign in to confirm/i

  // run karein args ke sath strategy klien bergantian agar YouTube request karein verifikasi bot
  const attempt = async (args, timeout) => {
    let lastErr
    for (let i = 0; i < strategies.length; i++) {
      const full = ['--force-ipv4', ...strategies[i], ...args]
      try {
        try {
          return await exec(bin, [...jsRuntimeArgs(), ...full], timeout)
        } catch (e) {
          if (jsRuntimeArgs().length && /no such option|unrecognized arguments|--js-runtimes/i.test(e.stderr || '')) return await exec(bin, full, timeout)
          throw e
        }
      } catch (e) {
        lastErr = e
        cleanupBase(id)
        if (!botCheck.test(`${e.stderr || ''}${e.stdout || ''}`) || i === strategies.length - 1) break
      }
    }
    throw lastErr
  }

  const release = await slot()
  try {
    // 1) info video (unwan, Duration, live?)
    const meta = await attempt(['--no-warnings', '--no-playlist', '--skip-download', '--print', '%(title)s\t%(duration)s\t%(is_live)s', ...net, '--', url], 60000)
    const [title = '', dur = '', live = ''] = String(meta.out).trim().split('\n').pop().split('\t')
    if (/^true$/i.test(live.trim())) throw new Error('Live stream jo abhi bhi ongoing abhi nahi supported. Istemal karein replay/VOD.')
    const duration = Number(dur)
    if (Number.isFinite(duration) && duration > 0 && end > duration) throw Object.assign(new Error('RANGE'), { videoDuration: duration })

    // 2) download karein sirf potongannya
    await attempt([
      '--no-warnings', '--no-playlist', '--no-mtime', '--socket-timeout', '20', '--retries', '2',
      '--download-sections', `*${start}-${end}`,
      '-f', 'bv*[ext=mp4][height<=720]+ba[ext=m4a]/b[ext=mp4][height<=720]/b[height<=720]/b',
      '--merge-output-format', 'mp4',
      ...net, '-o', `${base}-%(autonumber)s.%(ext)s`, '--', url
    ], 360000)

    const files = fs.readdirSync(BOT_TMP)
      .filter((f) => f.startsWith(id) && /\.(mp4|mkv|webm|mov)$/i.test(f))
      .map((f) => path.join(BOT_TMP, f))
      .filter((f) => fs.statSync(f).size > 0)
    const file = files.find((f) => f.toLowerCase().endsWith('.mp4')) || files[0]
    if (!file) throw new Error('File nateeja piece nahi mila baad yt-dlp khatam.')
    if (fs.statSync(file).size > limit) throw new Error(`Size nateeja melebihi limit ${Math.round(limit / 1048576)} MB. Koshish karein rentang waqt zyada chota.`)
    return { title, duration, file, cleanup: () => cleanupBase(id) }
  } catch (e) {
    cleanupBase(id)
    if (e.message === 'RANGE') throw e
    throw e.code === undefined && !e.stderr ? e : new Error(explain(e))
  } finally {
    release()
  }
}

const paths = { COOKIES_FILE, PROXY_FILE, BIN_DIR }

module.exports = { probe, paths, download, clip, ensure, install, update, status, find, hasFfmpeg, installHelp }
