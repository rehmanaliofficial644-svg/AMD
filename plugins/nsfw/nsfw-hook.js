// cr: Abdul MD
// plugins/nsfw/nsfw-hook.js — Passive hook for 18+ consent ("YES, I AM 18+") & numbered search selection (1-5)
'use strict'
const engine = require('../../lib/nsfwengine.js')

module.exports = {
  name: 'nsfw-hook',
  hook: true,
  init: () => {
    engine.startTmpCleanup()
  },
  passive: async (ctx) => {
    return engine.handlePassiveReply(ctx)
  }
}
