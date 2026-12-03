// cr: Abdul MD
// misc/rch2 — ek file: metadata + code feature (gabungan se engine2/plugins/misc/rch2.js)
const __hm = require("../../lib/adapter/e2.js")
const __meta = {
  "command": [
    "rch2",
    "reactch2",
    "reactchannel2"
  ],
  "category": "tools",
  "owner": false,
  "group": false,
  "admin": false,
  "botAdmin": false,
  "desc": "Feature rch2 (Abdul MD Pack)"
}
const __vdir = require('path').join(__dirname, "../../lib/ext/plugins/misc").split('\\').join('/')
module.exports = __hm.plugin("misc/rch2", __meta, async function () {
  const __dirname = __vdir, __filename = __vdir + '/rch2.js'
  const __hmDef = (m) => (m && m.__esModule ? m.default : m);
  const __hmExports = {};
  /**
   * ✧ Name   : React Channel V2
   * ✧ Version: 2.0
   * ✧ API    : api-faa.my.id
   * ✧ Command: .rch <url> [emoji]
   */
  
  const axios = __hmDef(require("axios"));
  
  const API_URL = 'https://api-faa.my.id/faa/react-channel'
  const API_KEY = 'faa-ganteng-sekali'
  
  let handler = async (m, { text, usedPrefix, command }) => {
    if (!text) {
      return m.reply(
        `❌ *Istemal ki misaal:*\n\n` +
        `${usedPrefix + command} https://whatsapp.com/channel/0029Vb... 🔥❤️🤍🫰`
      )
    }
  
    // Lein URL WhatsApp Channel
    const urlMatch = text.match(/https?:\/\/whatsapp\.com\/channel\/[^\s]+/i)
  
    if (!urlMatch) {
      return m.reply('❌ URL WhatsApp Channel ghalat hai!')
    }
  
    const url = urlMatch[0]
  
    // Lein emoji baad URL
    const reactText = text
      .replace(url, '')
      .trim()
  
    const react = reactText || '🔥❤️🤍🫰'
  
    await m.reply(
      `⏳ *Processing reaction...*\n\n` +
      `🔗 *Target:* ${url}\n` +
      `💫 *Reaction:* ${react}`
    )
  
    try {
      const { data } = await axios.get(API_URL, {
        params: {
          url,
          react,
          apikey: API_KEY
        },
        timeout: 60000
      })
  
      // Normalisasi response API
      const success =
        data?.success === true ||
        data?.status === true ||
        data?.status === 'success' ||
        data?.code === 200
  
      if (!success) {
        const message =
          data?.message ||
          data?.msg ||
          data?.error ||
          'Reaction Failed processed.'
  
        return m.reply(
          `❌ *REACTION Nakaam!*\n\n` +
          `🔗 *Target:* ${url}\n` +
          `💫 *Reaction:* ${react}\n` +
          `📄 *Response:* ${message}`
        )
      }
  
      await m.reply(
        `✅ *REACTION Kamyab!*\n\n` +
        `🔗 *Target:* ${url}\n` +
        `💫 *Reaction:* ${react}\n` +
        `📡 *Status:* Kamyabi se bhej diya gaya`
      )
  
    } catch (e) {
      console.error('RCH V2 ERROR:', e)
  
      let msg = e?.response?.data?.message ||
                e?.response?.data?.msg ||
                e?.message ||
                'Error aa gaya hai par server API.'
  
      if (typeof msg === 'object') {
        msg = JSON.stringify(msg)
      }
  
      return m.reply(
        `❌ *REACTION ERROR!*\n\n` +
        `🔗 *Target:* ${url}\n` +
        `💫 *Reaction:* ${react}\n` +
        `📄 *Error:* ${msg}`
      )
    }
  }
  
  handler.help = ['rch2']
  handler.tags = ['tools']
  handler.command = ['rch2', 'reactchannel2', 'reactch2']
  
  const __hmDefault = handler
  Object.defineProperty(__hmExports, "default", { enumerable: true, get: () => __hmDefault });
  return __hmExports
})
