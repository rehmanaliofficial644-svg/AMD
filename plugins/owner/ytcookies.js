// cr: Abdul MD
const fs = require('fs')
const { getMedia } = require('../../lib/utils')
const { paths } = require('../../lib/ytdlp')

module.exports = {
  name: 'ytcookies',
  command: ['ytcookies', 'setcookies'],
  category: 'owner',
  desc: 'Install karein cookies.txt (bhejein/reply file) agar YouTube/Instagram nahi request karein login',
  usage: '(bhejein file cookies.txt) | status | delete karein',
  owner: true,
  run: async ({ sock, msg, args, prefix, reply }) => {
    const sub = (args[0] || '').toLowerCase()
    if (sub === 'hapus') {
      fs.rmSync(paths.COOKIES_FILE, { force: true })
      return reply('🗑️ Cookies delete kiya gaya.')
    }
    if (sub === 'status') {
      return reply(fs.existsSync(paths.COOKIES_FILE) ? `✅ Cookies Installed (${(fs.statSync(paths.COOKIES_FILE).size / 1024).toFixed(1)} KB, tabdeel kiya gaya ${new Date(fs.statSync(paths.COOKIES_FILE).mtime).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB).` : 'Abhi maujood nahi hai cookies Installed.')
    }

    const media = await getMedia(sock, msg, ['documentMessage']).catch(() => null)
    if (!media) {
      return reply(
        `Bhejein file *cookies.txt* (format Netscape) ke sath caption ${prefix}ytcookies, ya reply file wo ke sath ${prefix}ytcookies.\n\n` +
          'Method create kar raha hai: login YouTube browser mein (disarankan Account Reserve), ekspor cookies ke sath ekstensi "Get cookies.txt LOCALLY".\n' +
          '⚠️ Mat use karein Account main. Cookies sakta Expired zyada fast agar used se IP server.'
      )
    }
    const text = media.buffer.toString('utf8')
    const valid = /youtube\.com|google\.com|instagram\.com/.test(text) && text.split('\n').some((l) => l.split('\t').length >= 7)
    if (!valid || text.length > 2_000_000) return reply('File nahi hai cookies.txt format Netscape jo valid (zaroori hai contains Row bertab ke liye youtube.com / instagram.com).')

    fs.mkdirSync(paths.BIN_DIR, { recursive: true })
    fs.writeFileSync(paths.COOKIES_FILE, text.startsWith('# Netscape') ? text : `# Netscape HTTP Cookie File\n${text}`, { mode: 0o600 })
    const n = text.split('\n').filter((l) => l && !l.startsWith('#') && l.split('\t').length >= 7).length
    await reply(`✅ Cookies Installed (${n} entri). Koshish karein dobara Button Play karein / .ytmp3.\nMessage contains file cookies sebaiknya delete kiya gaya se chat.`)
  }
}
