/**
 * VFS Screening Kiosk — Electron Preload Script
 *
 * Exposes a safe, narrow API surface to the renderer via contextBridge.
 * The renderer never has direct access to Node.js or Electron internals —
 * only the methods explicitly listed here.
 */

'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {

  // ── Commands (renderer → main) ──────────────────────────────

  /** Launch mpv with the given file path and film title. */
  playFilm: (filePath, title) =>
    ipcRenderer.invoke('play-film', filePath, title),

  /** Toggle mpv's pause state. */
  togglePause: () =>
    ipcRenderer.invoke('toggle-pause'),

  /** Kill mpv immediately. */
  stopFilm: () =>
    ipcRenderer.invoke('stop-film'),

  /** Seek to an absolute position (seconds). */
  seek: (seconds) =>
    ipcRenderer.invoke('seek', seconds),

  /** Check whether mpv is installed on the host machine. */
  getMpvInstalled: () =>
    ipcRenderer.invoke('get-mpv-installed'),

  // ── Events (main → renderer) ─────────────────────────────────
  // Each returns a cleanup function you can call to unsubscribe.

  /** Fired ~60× per second with the current playhead position. */
  onMpvPosition: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('mpv-position', handler)
    return () => ipcRenderer.off('mpv-position', handler)
  },

  /** Fired once when mpv reports the total duration of the file. */
  onMpvDuration: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('mpv-duration', handler)
    return () => ipcRenderer.off('mpv-duration', handler)
  },

  /** Fired when the pause state changes (true = paused, false = playing). */
  onMpvPauseState: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('mpv-pause-state', handler)
    return () => ipcRenderer.off('mpv-pause-state', handler)
  },

  /** Fired when mpv reaches end-of-file or is killed. */
  onMpvEnded: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('mpv-ended', handler)
    return () => ipcRenderer.off('mpv-ended', handler)
  },

  /** Fired when mpv encounters an error (e.g. file not found, not installed). */
  onMpvError: (callback) => {
    const handler = (_, msg) => callback(msg)
    ipcRenderer.on('mpv-error', handler)
    return () => ipcRenderer.off('mpv-error', handler)
  },
})
