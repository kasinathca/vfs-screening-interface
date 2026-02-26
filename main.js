/**
 * VFS Screening Kiosk — Electron Main Process
 *
 * Responsibilities:
 *  - Create the kiosk BrowserWindow
 *  - Spawn mpv as a child process with a JSON IPC socket
 *  - Bridge mpv commands (play / pause / stop / seek) from the renderer
 *  - Stream real-time playhead position back to the renderer
 *
 * Prerequisites:
 *  - mpv must be installed and on PATH (or set MPV_PATH below)
 *    Windows : https://mpv.io/installation/  →  scoop install mpv
 *    macOS   : brew install mpv
 *    Linux   : sudo apt install mpv  (or distro equivalent)
 */

'use strict'

const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron')
const { spawn } = require('child_process')
const net  = require('net')
const path = require('path')
const os   = require('os')
const fs   = require('fs')

// ── CONFIGURATION ──────────────────────────────────────────────────────────────
// If mpv is not on PATH, set the full path here:
//   Windows : 'C:\\Program Files\\mpv\\mpv.exe'
//   macOS   : '/opt/homebrew/bin/mpv'
//   Linux   : '/usr/bin/mpv'
const MPV_PATH = process.env.MPV_PATH ||
  (process.platform === 'win32' ? 'C:\\mpv\\mpv.exe' : 'mpv')

// mpv JSON IPC socket/pipe path
const IPC_PATH = process.platform === 'win32'
  ? '\\\\.\\pipe\\vfs-mpv'
  : path.join(os.tmpdir(), 'vfs-mpv.sock')

// Watermark Lua script (bundled in /assets)
const WATERMARK_SCRIPT = path.join(__dirname, 'assets', 'watermark.lua')

// Dev mode flag
const IS_DEV = process.argv.includes('--dev')

// ── STATE ──────────────────────────────────────────────────────────────────────
let win        = null   // BrowserWindow
let mpvProcess = null   // child_process handle
let ipcClient  = null   // net.Socket connected to mpv IPC
let ipcBuffer  = ''     // partial JSON accumulator
let ipcReqId   = 20     // request IDs (1–10 reserved for observe_property)
let mpvDuration = 0     // cached duration in seconds

// ── WINDOW ─────────────────────────────────────────────────────────────────────
function createWindow () {
  win = new BrowserWindow({
    width:           1440,
    height:          900,
    minWidth:        900,
    minHeight:       600,
    backgroundColor: '#070604',
    autoHideMenuBar: true,
    // macOS traffic lights sit inside the header
    titleBarStyle:   process.platform === 'darwin' ? 'hiddenInset' : 'default',
    frame:           true,
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
      sandbox:          false,
    },
  })

  win.loadFile('vfs-screening.html')

  if (IS_DEV) {
    win.webContents.openDevTools({ mode: 'detach' })
  }

  win.on('closed', () => {
    win = null
    killMpv()
  })
}

// ── APP LIFECYCLE ──────────────────────────────────────────────────────────────
Menu.setApplicationMenu(null)
app.whenReady().then(createWindow)

app.on('window-all-closed', () => {
  killMpv()
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (!win) createWindow()
})

// ── MPV PROCESS MANAGEMENT ────────────────────────────────────────────────────
function killMpv () {
  if (ipcClient)  { try { ipcClient.destroy()  } catch {} ; ipcClient  = null }
  if (mpvProcess) { try { mpvProcess.kill('SIGTERM') } catch {} ; mpvProcess = null }
  ipcBuffer   = ''
  mpvDuration = 0
}

/**
 * Send a JSON command to mpv over the IPC socket.
 * Returns a Promise that resolves to the request_id on success.
 */
function sendMpvCommand (command) {
  return new Promise((resolve, reject) => {
    if (!ipcClient || ipcClient.destroyed) {
      return reject(new Error('mpv IPC not connected'))
    }
    const id  = ++ipcReqId
    const msg = JSON.stringify({ command, request_id: id }) + '\n'
    ipcClient.write(msg, err => err ? reject(err) : resolve(id))
  })
}

/**
 * Parse the newline-delimited JSON stream from mpv's IPC socket and
 * forward relevant events to the renderer.
 */
function handleIpcData (raw) {
  ipcBuffer += raw.toString()
  const lines = ipcBuffer.split('\n')
  ipcBuffer   = lines.pop() // keep trailing partial line

  for (const line of lines) {
    if (!line.trim()) continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }

    // Property change events (registered via observe_property below)
    if (msg.event === 'property-change') {
      if (msg.name === 'time-pos' && typeof msg.data === 'number') {
        if (win) win.webContents.send('mpv-position', { pos: msg.data, duration: mpvDuration })
      }
      if (msg.name === 'duration' && typeof msg.data === 'number') {
        mpvDuration = msg.data
        if (win) win.webContents.send('mpv-duration', { duration: msg.data })
      }
      if (msg.name === 'pause') {
        if (win) win.webContents.send('mpv-pause-state', { paused: Boolean(msg.data) })
      }
    }

    // End of file — tell the renderer the film is done
    if (msg.event === 'end-file') {
      if (win) win.webContents.send('mpv-ended')
      mpvDuration = 0
    }
  }
}

/**
 * Retry-connect to the mpv IPC socket after mpv has started.
 * mpv takes a moment to create the socket, so we retry a few times.
 */
function connectMpvIpc (retries = 15) {
  // Clean up any dead socket file on unix before first attempt
  if (retries === 15 && process.platform !== 'win32') {
    try { fs.unlinkSync(IPC_PATH) } catch {}
  }

  setTimeout(() => {
    const client = net.createConnection(IPC_PATH)

    client.once('connect', () => {
      ipcClient = client
      console.log('[VFS] mpv IPC connected ✓')

      // Subscribe to property changes
      client.write(JSON.stringify({ command: ['observe_property', 1, 'time-pos']  }) + '\n')
      client.write(JSON.stringify({ command: ['observe_property', 2, 'duration']  }) + '\n')
      client.write(JSON.stringify({ command: ['observe_property', 3, 'pause']     }) + '\n')
    })

    client.on('data',  handleIpcData)

    client.on('error', () => {
      // Socket not ready yet — retry
      if (retries > 0) {
        connectMpvIpc(retries - 1)
      } else {
        console.error('[VFS] mpv IPC failed to connect after all retries')
        if (win) win.webContents.send('mpv-error', 'Could not connect to mpv IPC. Is mpv installed?')
      }
    })

    client.on('close', () => {
      ipcClient = null
    })
  }, 350) // wait 350 ms before each attempt
}

// ── IPC HANDLERS (renderer → main) ────────────────────────────────────────────

/**
 * play-film: launch mpv with the given file path.
 *
 * The renderer sends { path, title }. If the file doesn't exist,
 * a file-picker dialog opens so the user can locate it.
 */
ipcMain.handle('play-film', async (event, filePath, title) => {
  // If no path provided (placeholder data), open a file picker
  if (!filePath || filePath.startsWith('/films/')) {
    const result = await dialog.showOpenDialog(win, {
      title:       `Locate file for: ${title}`,
      buttonLabel: 'Screen this film',
      filters: [
        { name: 'Video files', extensions: ['mp4','mkv','mov','avi','webm','m4v','wmv','ts'] },
        { name: 'All files',   extensions: ['*'] },
      ],
      properties: ['openFile'],
    })
    if (result.canceled || !result.filePaths.length) {
      return { ok: false, reason: 'cancelled' }
    }
    filePath = result.filePaths[0]
  }

  killMpv()

  const args = [
    filePath,
    '--fs',                                   // fullscreen
    '--no-osc',                               // hide default on-screen controls
    `--input-ipc-server=${IPC_PATH}`,          // JSON IPC
    `--title=VFS — ${title}`,
    '--keep-open=no',                         // quit mpv when the film ends
    '--quiet',
    // Slightly darken the edges so the watermark reads well
    '--vf=vignette',
  ]

  // Add watermark script if it exists
  if (fs.existsSync(WATERMARK_SCRIPT)) {
    args.push(`--script=${WATERMARK_SCRIPT}`)
  } else {
    // Fallback: plain OSD watermark
    args.push('--osd-level=2', '--osd-msg2=VFS · VIT FILM SOCIETY')
  }

  console.log('[VFS] Launching mpv:', MPV_PATH, args.slice(0,3).join(' '), '…')

  mpvProcess = spawn(MPV_PATH, args, {
    detached: false,
    stdio:    ['ignore', 'pipe', 'pipe'],
  })

  mpvProcess.stdout.on('data', d => console.log('[mpv out]', d.toString().trim()))
  mpvProcess.stderr.on('data', d => console.log('[mpv err]', d.toString().trim()))

  mpvProcess.on('error', err => {
    console.error('[VFS] Failed to spawn mpv:', err.message)
    if (win) win.webContents.send('mpv-error',
      `mpv not found. Install mpv and ensure it is on your PATH.\n\n${err.message}`)
    mpvProcess = null
  })

  mpvProcess.on('exit', code => {
    console.log('[VFS] mpv exited, code:', code)
    mpvProcess = null
    ipcClient  = null
    if (win) win.webContents.send('mpv-ended')
  })

  connectMpvIpc()
  return { ok: true, filePath }
})

/** toggle-pause: cycle mpv's pause state */
ipcMain.handle('toggle-pause', () =>
  sendMpvCommand(['cycle', 'pause']).catch(e => ({ error: e.message }))
)

/** stop-film: kill mpv immediately */
ipcMain.handle('stop-film', () => {
  killMpv()
  return { ok: true }
})

/**
 * seek: jump to an absolute position (seconds).
 * Called when the user clicks the progress bar.
 */
ipcMain.handle('seek', (event, seconds) =>
  sendMpvCommand(['seek', seconds, 'absolute']).catch(e => ({ error: e.message }))
)

/** get-mpv-installed: check if mpv is reachable */
ipcMain.handle('get-mpv-installed', () => {
  return new Promise(resolve => {
    // On Windows, mpv.exe is a GUI subsystem binary — stdout is silent.
    // Use mpv.com (console wrapper) for version probing if available.
    const probePath = process.platform === 'win32'
      ? MPV_PATH.replace(/mpv\.exe$/i, 'mpv.com')
      : MPV_PATH
    const probe = spawn(probePath, ['--version'], { stdio: 'pipe' })
    let out = ''
    probe.stdout.on('data', d => { out += d.toString() })
    probe.stderr.on('data', d => { out += d.toString() })
    probe.on('close', code => resolve({ installed: code === 0, version: out.split('\n')[0] || '' }))
    probe.on('error', () => {
      // Fallback: try the .exe itself
      const fallback = spawn(MPV_PATH, ['--version'], { stdio: 'pipe' })
      fallback.on('close', c => resolve({ installed: c === 0, version: '' }))
      fallback.on('error', () => resolve({ installed: false, version: '' }))
    })
  })
})
