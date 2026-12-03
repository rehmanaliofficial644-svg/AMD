// cr: Abdul MD
// plugins/nsfw/xvideos.js — 18+ XVideos Search & yt-dlp Video Downloader
'use strict'
const engine = require('../../lib/nsfwengine.js')

module.exports = {
  name: 'xvideos',
  command: ['xvideos', 'xvideo', 'xv', 'xvid', 'xvdl'],
  category: 'nsfw',
  emoji: '🔞',
  plain: true,
  selfReact: true,
  desc: 'Search or download 18+ videos from xvideos.com (18+ gate & owner controls enforced)',
  usage: '<xvideos URL | search keyword>',
  run: async (ctx) => engine.handleCommand('xvideos', ctx)
}
