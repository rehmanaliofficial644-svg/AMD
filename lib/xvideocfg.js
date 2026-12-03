// cr: Abdul MD
// lib/xvideocfg.js — Owner-only NSFW Controls (.nsfw on/off per group + .nsfwglobal on/off)
// Groups are DISABLED by default until Owner enables them with .nsfw on.
'use strict'

const st = require('./jstore.js').open('nsfw_cfg', { globalEnabled: true, groups: {} })

function isAllowed(from, isGroup, isOwner) {
  if (!st.data.globalEnabled && !isOwner) {
    return { ok: false, reason: 'Disabled by the owner' }
  }
  if (isGroup && !st.data.groups[from]) {
    if (!isOwner) return { ok: false, reason: 'Disabled by the owner' }
    // Even for owner in group if explicitly off? Owner is allowed or can turn on, let's allow owner to test or enforce group toggle cleanly:
    // Spec: "Disabled in groups by default. The owner enables per group with .nsfw on/off, and has a global switch .nsfwglobal on/off. When off, reply 'Disabled by the owner'."
    return { ok: false, reason: 'Disabled by the owner' }
  }
  if (!st.data.globalEnabled) {
    return { ok: false, reason: 'Disabled by the owner' }
  }
  return { ok: true }
}

function setGroup(jid, val) {
  if (!st.data.groups || typeof st.data.groups !== 'object') st.data.groups = {}
  st.data.groups[jid] = !!val
  st.save()
  return st.data.groups[jid]
}

function setGlobal(val) {
  st.data.globalEnabled = !!val
  st.save()
  return st.data.globalEnabled
}

function status(from, isGroup) {
  return {
    global: !!st.data.globalEnabled,
    group: isGroup ? !!st.data.groups?.[from] : true
  }
}

module.exports = { isAllowed, setGroup, setGlobal, status }
