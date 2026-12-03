// cr: Abdul MD
// Owner-Only Command: .notifierstatus — Check dedicated PAIR_NOTIFIER_NUMBER health, queue, & trigger first-time pair
'use strict'
const config = require('../../config.js')
const pairnotifier = require('../../lib/pairnotifier.js')

module.exports = {
  name: 'notifierstatus',
  command: ['notifierstatus', 'pairnotifier'],
  category: 'owner',
  owner: true,
  plain: true,
  emoji: '📡',
  desc: 'Dedicated Pair Notifier session ki status, last send time, queue length check karein (Owner Only)',
  usage: '[pair | qr]',
  run: async ({ args, prefix, reply, isOwner }) => {
    if (!isOwner) return reply(config.mess.only.owner)
    const p = prefix || '.'
    const sub = String(args[0] || '').toLowerCase()

    if (sub === 'pair' || sub === 'code') {
      await reply(`⏳ Dedicated Notifier (+${config.PAIR_NOTIFIER_NUMBER}) ke liye pairing code ban raha hai...`)
      const res = await pairnotifier.startNotifier({ mode: 'code', fresh: true })
      if (!res.ok) return reply(`❌ Notifier pair error: ${res.error}`)
      if (res.alreadyLinked) return reply(`✅ Dedicated Notifier (+${config.PAIR_NOTIFIER_NUMBER}) pehle se connected hai!`)
      const fmtCode = String(res.pairingCode || '').replace(/(.{4})(.{4})/, '$1-$2')
      return reply([
        '╭───「 🔐 *DEDICATED NOTIFIER PAIRING CODE* 」───╮',
        `│ 📱 *Notifier* : +${config.PAIR_NOTIFIER_NUMBER}`,
        `│ 🔑 *Code*     : *${fmtCode}*`,
        '├────────────────────────────────────────────────┤',
        '│ Is number par WhatsApp kholein → Linked Devices',
        `│ → Link with phone number → *${fmtCode}* daalein!`,
        '╰────────────────────────────────────────────────╯'
      ].join('\n'))
    }

    const st = pairnotifier.getStatus()
    const fmtTs = (ts) => ts ? new Date(ts).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' }) : 'Never'
    return reply([
      '╭───「 📡 *DEDICATED PAIR NOTIFIER STATUS* 」───╮',
      `│ 📱 *Number*       : +${st.number}`,
      `│ 🔌 *Status*       : ${st.connected ? '🟢 Connected' : `🔴 ${st.status}`}`,
      `│ 🕒 *Connected At* : ${fmtTs(st.connectedAt)}`,
      `│ ✉️ *Last Send*    : ${fmtTs(st.lastSendAt)}`,
      `│ 📥 *Queue Length* : ${st.queueLength}`,
      `│ 📊 *Sent / Fail*  : ${st.totalSent} / ${st.totalFailed}`,
      ...(st.lastError ? [`│ ⚠️ *Last Error*   : ${st.lastError}`] : []),
      '├───────────────────────────────────────────────┤',
      `│ • *${p}notifierstatus pair* — First-time pairing code lein`,
      '╰───────────────────────────────────────────────╯'
    ].join('\n'))
  }
}
