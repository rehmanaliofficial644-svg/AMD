// cr: Abdul MD
// lib/youtube.js — Bulletproof Multi-Engine YouTube Search + Keyless Multi-API MP3/MP4 Resolver
'use strict'
const axios = require('axios')

let ytsPkg = null
try { ytsPkg = require('yt-search') } catch {}
let btch = null
try { btch = require('btch-downloader') } catch {}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`
const thumbOf = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
const cut = (s, n = 60) => {
  const t = String(s || '')
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function videoIdFrom(url) {
  try {
    const u = new URL(String(url))
    const host = u.hostname.replace(/^www\.|^m\./, '')
    if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null
    if (host.endsWith('youtube.com')) {
      if (u.searchParams.get('v')) return u.searchParams.get('v')
      const m = u.pathname.match(/\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/)
      if (m) return m[1]
    }
  } catch {}
  const m = String(url || '').match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([a-zA-Z0-9_-]{11})/)
  return m ? m[1] : null
}

function normalizeUrl(raw) {
  const id = videoIdFrom(raw)
  return id ? watchUrl(id) : String(raw || '').trim()
}

const textOf = (node) => node?.simpleText ?? node?.runs?.map((r) => r.text).join('') ?? ''

function collectRenderers(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.videoRenderer?.videoId) out.push(node.videoRenderer)
  for (const v of Array.isArray(node) ? node : Object.values(node)) collectRenderers(v, out)
  return out
}

async function search(query, limit = 10) {
  const q = String(query || '').trim()
  if (!q) throw new Error('Search query likhein.')
  const cacheKey = `yt_s:${q.toLowerCase()}:${limit}`
  try {
    const cached = require('./speedcache.js').searchCache.get(cacheKey)
    if (cached && cached.length) return cached
  } catch {}

  // If user directly passed a YouTube URL, resolve info cleanly
  const directId = videoIdFrom(q)
  if (directId && ytsPkg) {
    try {
      const v = await ytsPkg({ videoId: directId })
      if (v && v.videoId) {
        return [{
          id: v.videoId,
          url: v.url || watchUrl(v.videoId),
          title: v.title || 'YouTube Video',
          channel: v.author?.name || 'YouTube',
          duration: v.timestamp || v.duration?.timestamp || '0:00',
          views: String(v.views || '0'),
          published: v.ago || '',
          thumb: v.thumbnail || thumbOf(v.videoId)
        }]
      }
    } catch {}
  }

  // 1) Primary: yt-search (fast, reliable, no API key)
  if (ytsPkg) {
    try {
      const r = await ytsPkg(q)
      const vids = (r?.videos || []).slice(0, limit).map((v) => ({
        id: v.videoId,
        url: v.url || watchUrl(v.videoId),
        title: v.title || 'Untitled',
        channel: v.author?.name || 'YouTube',
        duration: v.timestamp || v.duration?.timestamp || '0:00',
        views: String(v.views || '0'),
        published: v.ago || '',
        thumb: v.thumbnail || thumbOf(v.videoId)
      }))
      if (vids.length) { try { require('./speedcache.js').searchCache.set(cacheKey, vids) } catch {}; return vids }
    } catch {}
  }

  // 2) Secondary: youtubei.js Innertube
  try {
    const { Innertube } = require('youtubei.js')
    const yt = await Innertube.create()
    const res = await yt.search(q, { type: 'video' })
    const vids = (res?.videos || []).slice(0, limit).map((v) => ({
      id: v.id,
      url: watchUrl(v.id),
      title: v.title?.text || 'Untitled',
      channel: v.author?.name || 'YouTube',
      duration: v.duration?.text || '0:00',
      views: v.view_count?.text || '',
      published: v.published?.text || '',
      thumb: v.thumbnails?.[v.thumbnails.length - 1]?.url || thumbOf(v.id)
    }))
    if (vids.length) return vids
  } catch {}

  // 3) Tertiary: Direct HTML scrape (English locale)
  const res = await axios.get('https://www.youtube.com/results', {
    params: { search_query: q, hl: 'en', gl: 'US' },
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1' },
    timeout: 15000
  })
  const m = String(res.data).match(/var ytInitialData\s*=\s*(\{.*?\});\s*<\/script>/s)
  if (!m) throw new Error('YouTube results load nahi ho sake.')
  const data = JSON.parse(m[1])
  const seen = new Set()
  const items = []
  for (const v of collectRenderers(data)) {
    if (seen.has(v.videoId)) continue
    seen.add(v.videoId)
    items.push({
      id: v.videoId,
      url: watchUrl(v.videoId),
      title: textOf(v.title) || 'Untitled',
      channel: textOf(v.ownerText) || textOf(v.longBylineText) || 'YouTube',
      duration: textOf(v.lengthText) || '0:00',
      views: textOf(v.viewCountText) || '',
      published: textOf(v.publishedTimeText) || '',
      thumb: thumbOf(v.videoId)
    })
    if (items.length >= limit) break
  }
  if (!items.length) throw new Error('Koi YouTube video nahi mili.')
  return items
}

function pickUrlDeep(obj, preferredKeys = ['dl', 'download_url', 'downloadUrl', 'download', 'mp4', 'mp3', 'url', 'link']) {
  if (!obj) return null
  if (typeof obj === 'string') return /^https?:\/\//i.test(obj) ? obj : null
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = pickUrlDeep(item, preferredKeys)
      if (hit) return hit
    }
    return null
  }
  if (typeof obj === 'object') {
    for (const k of preferredKeys) {
      if (typeof obj[k] === 'string' && /^https?:\/\//i.test(obj[k])) return obj[k]
    }
    for (const k of preferredKeys) {
      if (obj[k] && typeof obj[k] === 'object') {
        const hit = pickUrlDeep(obj[k], preferredKeys)
        if (hit) return hit
      }
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') {
        const hit = pickUrlDeep(v, preferredKeys)
        if (hit) return hit
      }
    }
  }
  return null
}

// Race multiple independent keyless YouTube APIs -> first working download URL wins!
async function resolveDownload(rawUrl, type = 'mp4') {
  const url = normalizeUrl(rawUrl)
  const isAudio = type === 'mp3' || type === 'audio'
  const enc = encodeURIComponent(url)
  const keys = isAudio
    ? ['mp3', 'audio', 'audioUrl', 'audio_url', 'dl', 'download_url', 'downloadUrl', 'download', 'url', 'link']
    : ['mp4', 'video', 'videoUrl', 'video_url', 'dl', 'download_url', 'downloadUrl', 'download', 'url', 'link']

  const providers = [
    ['btch', async () => {
      if (!btch || typeof btch.youtube !== 'function') throw new Error('btch unavailable')
      const r = await btch.youtube(url)
      const dl = isAudio ? (r?.mp3 || pickUrlDeep(r, keys)) : (r?.mp4 || pickUrlDeep(r, keys))
      if (!dl) throw new Error('no url')
      return { url: dl, title: r?.title || '' }
    }],
    ['siputzx', async () => {
      const ep = isAudio ? 'ytmp3' : 'ytmp4'
      const { data } = await axios.get(`https://api.siputzx.my.id/api/d/${ep}?url=${enc}`, { headers: { 'User-Agent': UA }, timeout: 10000 })
      const dl = pickUrlDeep(data?.data || data?.result || data, keys)
      if (!dl) throw new Error('no url')
      return { url: dl, title: data?.data?.title || data?.result?.title || '' }
    }],
    ['vreden', async () => {
      const ep = isAudio ? 'ytmp3' : 'ytmp4'
      const { data } = await axios.get(`https://api.vreden.my.id/api/${ep}?url=${enc}`, { headers: { 'User-Agent': UA }, timeout: 10000 })
      const dl = pickUrlDeep(data?.result?.download || data?.result || data, keys)
      if (!dl) throw new Error('no url')
      return { url: dl, title: data?.result?.metadata?.title || data?.result?.title || '' }
    }],
    ['davidcyril', async () => {
      const ep = isAudio ? 'ytmp3' : 'ytmp4'
      const { data } = await axios.get(`https://apis.davidcyriltech.my.id/download/${ep}?url=${enc}`, { headers: { 'User-Agent': UA }, timeout: 10000 })
      const dl = pickUrlDeep(data?.result || data, keys)
      if (!dl) throw new Error('no url')
      return { url: dl, title: data?.result?.title || '' }
    }],
    ['giftedtech', async () => {
      const ep = isAudio ? 'ytmp3' : 'ytmp4'
      const { data } = await axios.get(`https://api.giftedtech.web.id/api/download/${ep}?apikey=gifted&url=${enc}`, { headers: { 'User-Agent': UA }, timeout: 10000 })
      const dl = pickUrlDeep(data?.result || data, keys)
      if (!dl) throw new Error('no url')
      return { url: dl, title: data?.result?.title || '' }
    }],
    ['ryzendesu', async () => {
      const ep = isAudio ? 'ytmp3' : 'ytmp4'
      const { data } = await axios.get(`https://api.ryzendesu.vip/api/downloader/${ep}?url=${enc}`, { headers: { 'User-Agent': UA }, timeout: 10000 })
      const dl = pickUrlDeep(data, keys)
      if (!dl) throw new Error('no url')
      return { url: dl, title: data?.title || '' }
    }],
    ['agatz', async () => {
      const ep = isAudio ? 'ytmp3' : 'ytmp4'
      const { data } = await axios.get(`https://api.agatz.xyz/api/${ep}?url=${enc}`, { headers: { 'User-Agent': UA }, timeout: 10000 })
      const dl = pickUrlDeep(data?.data || data, keys)
      if (!dl) throw new Error('no url')
      return { url: dl, title: data?.data?.title || '' }
    }]
  ]

  if (isAudio) {
    providers.push(['savetube', async () => {
      const r = await require('./savetube.js').audio(url)
      return { url: r.url, title: r.title || '' }
    }])
  }

  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))])
  const pending = new Map(providers.map(([name, fn]) => [
    name,
    withTimeout(fn(), 11000).then((r) => ({ name, r }), (e) => ({ name, e }))
  ]))

  while (pending.size) {
    const res = await Promise.race(pending.values())
    pending.delete(res.name)
    if (res.e || !res.r?.url) continue
    // Verify buffer is actually downloadable media, not HTML error page
    try {
      const dlRes = await axios.get(res.r.url, {
        responseType: 'arraybuffer',
        timeout: 90000,
        maxRedirects: 8,
        headers: { 'User-Agent': UA, Accept: '*/*' },
        validateStatus: (s) => s >= 200 && s < 400
      })
      const buf = Buffer.from(dlRes.data)
      if (buf.length < 8192) continue
      const head = buf.subarray(0, 32).toString('utf8').trim().toLowerCase()
      if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) continue
      return { url: res.r.url, title: res.r.title || '', buffer: buf, provider: res.name }
    } catch {}
  }

  return null
}

module.exports = { search, videoIdFrom, normalizeUrl, watchUrl, thumbOf, cut, resolveDownload }
