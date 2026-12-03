// cr: Abdul MD
// plugins/nsfw/nsfwcontrol.js — Owner-only NSFW Controls (.nsfw on/off per group & .nsfwglobal on/off)
'use strict'
const config = require('../../config.js')
const xcfg = require('../../lib/xvideocfg.js')

module.exports = {
  name: 'nsfwcontrol',
  command: ['nsfw', 'nsfwglobal'],
  category: 'nsfw',
  owner: true,
  plain: true,
  emoji: '🔒',
  desc: 'Owner control for 18+ NSFW commands: .nsfw on/off (per group) & .nsfwglobal on/off',
  usage: '<on|off>',
  run: async ({ from, command, args, prefix, reply, isGroup, isOwner }) => {
    if (!isOwner) return reply(config.mess.only.owner)
    const p = prefix || '.'
    const cmd = String(command || '').toLowerCase()
    const sub = String(args[0] || '').toLowerCase()
    const st = xcfg.status(from, isGroup)

    if (cmd === 'nsfwglobal') {
      if (sub === 'on' || sub === 'off') {
        const v = xcfg.setGlobal(sub === 'on')
        return reply(`✅ Global NSFW (.xvideos / .pornhub) is now *${v ? 'ON 🔞' : 'OFF 🔒'}*.`)
      }
      return reply(`🔞 Global NSFW status: *${st.global ? 'ON' : 'OFF'}*
Usage: *${p}nsfwglobal on* | *${p}nsfwglobal off*`)
    }

    if (!isGroup) {
      return reply([
        '╭───「 🔞 *NSFW CONTROL (OWNER ONLY)* 」───╮',
        `│ ▸ *Global Switch* : ${st.global ? '✅ ON' : '❌ OFF'}`,
        `│ • *${p}nsfwglobal on/off* — Toggle globally`,
        `│ • *${p}nsfw on/off* — Run inside a group to enable/disable for that group`,
        '╰────────────────────────────────────────╯'
      ].join('
'))
    }

    if (sub === 'on' || sub === 'off') {
      const v = xcfg.setGroup(from, sub === 'on')
      return reply(`✅ NSFW commands in this group are now *${v ? 'ON 🔞' : 'OFF 🔒'}*.`)
    }

    return reply(`🔞 Group NSFW status: *${st.group ? 'ON' : 'OFF'}* (Global: ${st.global ? 'ON' : 'OFF'})
Usage: *${p}nsfw on* | *${p}nsfw off*`)
  }
}
