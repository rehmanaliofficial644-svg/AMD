// cr: Abdul MD
// tools/rch — ek file: metadata + code feature (gabungan se engine2/plugins/tools/rch.js)
const __hm = require("../../lib/adapter/e2.js")
const __meta = {
  "command": ["reactchannel"],
  "category": "tools",
  "owner": false,
  "group": false,
  "admin": false,
  "botAdmin": false,
  "desc": "Feature reactchannel (Abdul MD Pack)"
}
const __vdir = require('path').join(__dirname, "../../lib/ext/plugins/tools").split('\\').join('/')
module.exports = __hm.plugin("tools/rch", __meta, async function () {
  const __dirname = __vdir, __filename = __vdir + '/rch.js'
  const __hmExports = {};
  // @description React paigham WhatsApp Channel
  // @category Tools
  // @url https://apiii-xrina.vercel.app/
  
  
  let handler = async (m, {
      conn,
      text,
      usedPrefix,
      command
  }) => {
      if (!text) {
          throw `Misaal:\n${usedPrefix + command} https://whatsapp.com/channel/0029Vb7JOvhEwEjnQgO8Ui3d 👍`
      }
  
      let args = text.trim().split(/\s+/)
      let url = args[0]
      let reaction = args[1] || '👍'
  
      if (!url.includes('whatsapp.com/channel/')) {
          throw '❌ URL zaroori berupa link Message WhatsApp Channel.'
      }
  
      try {
          let api = `https://apiii-xrina.vercel.app/tools/rch?url=${encodeURIComponent(url)}&reaction=${encodeURIComponent(reaction)}&apikey=${(global.apiKeys && global.apiKeys.xrina) || ''}`
  
          let res = await fetch(api)
          let json = await res.json()
  
          if (!json.status) {
              throw json.message || 'Failed! Send nahi ho saka reaction.'
          }
  
          let data = json.data || {}
  
          await m.reply(
              `✅ *Reaction kamyab bheja gaya!*\n\n` +
              `💬 Reaction : ${data.reaction?.join(' ') || reaction}\n` +
              `📢 Channel : WhatsApp Channel\n` +
              `📝 Status : ${data.message || 'Success send kar raha hai react message par channel'}`
          )
      } catch (e) {
          console.error('[RCH]', e)
          throw `❌ Bhejne mein nakami hui reaction:\n${e.message || e}`
      }
  }
  
  handler.help = ['rch <url> <reaction>']
  handler.tags = ['tools']
  handler.command = ['reactchannel']
  
  const __hmDefault = handler
  Object.defineProperty(__hmExports, "default", { enumerable: true, get: () => __hmDefault });
  return __hmExports
})
