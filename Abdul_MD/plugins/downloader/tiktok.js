// cr: Abdul MD
// TikTok No-Watermark HD Video & Audio Downloader (.tiktok / .tt / .ttdl)
'use strict'
const axios = require('axios')

module.exports = {
  name: 'tiktok',
  command: ['tiktok', 'tt'],
  category: 'downloader',
  emoji: '🎬',
  plain: true,
  desc: 'TikTok Video (No Watermark HD) ya Photo Slideshow download karein',
  usage: '<tiktok_url>',
  run: async ({ sock, from, msg, text, prefix, reply }) => {
    const p = prefix || '.'
    const url = (text || '').match(/https?:\/\/[^\s]+/i)?.[0]
    if (!url || !/tiktok\.com/i.test(url)) {
      return reply(`⚠️ Sahi TikTok link dein.\n*Example:* \`${p}tiktok https://vt.tiktok.com/xxxx\``)
    }
    try {
      const r = await axios.get(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 20000
      })
      const d = r.data?.data
      if (!d) return reply('❌ TikTok data load nahi ho saka. Link check karein.')
      const rawSend = sock.__rawSend || sock.sendMessage.bind(sock)
      const cap = `🎬 *TikTok Downloader — Abdul MD*\n▸ *Title:* ${d.title || '-'}\n▸ *Author:* ${d.author?.nickname || '-'}\n▸ *Views:* ${Number(d.play_count || 0).toLocaleString()} | ❤️ ${Number(d.digg_count || 0).toLocaleString()}`

      if (Array.isArray(d.images) && d.images.length) {
        for (let i = 0; i < Math.min(d.images.length, 6); i++) {
          const im = await axios.get(d.images[i], { responseType: 'arraybuffer', timeout: 20000 })
          await rawSend(from, { image: Buffer.from(im.data), caption: i === 0 ? cap : undefined }, { quoted: msg })
        }
        return
      }
      const vidUrl = d.hdplay || d.play
      if (!vidUrl) return reply('❌ Is TikTok post mein koi downloadable video nahi mili.')
      const vid = await axios.get(vidUrl, { responseType: 'arraybuffer', timeout: 35000 })
      await rawSend(from, { video: Buffer.from(vid.data), mimetype: 'video/mp4', caption: cap }, { quoted: msg })
    } catch (e) {
      return reply('❌ TikTok download fail ho gaya: ' + (e.message || 'Dobara try karein.'))
    }
  }
}
