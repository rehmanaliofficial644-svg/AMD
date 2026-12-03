// cr: Abdul MD
// plugins/nsfw/pornhub.js — 18+ Pornhub Search & yt-dlp Video Downloader
'use strict'
const engine = require('../../lib/nsfwengine.js')

module.exports = {
  name: 'pornhub',
  command: ['pornhub', 'ph', 'phub', 'phdl'],
  category: 'nsfw',
  emoji: '🔞',
  plain: true,
  selfReact: true,
  desc: 'Search or download 18+ videos from pornhub.com (18+ gate & owner controls enforced)',
  usage: '<pornhub URL | search keyword>',
  run: async (ctx) => engine.handleCommand('pornhub', ctx)
}
