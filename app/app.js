import { el } from './el.js'

const main = document.querySelector('main')
const dialog = document.querySelector('dialog')

let state // what the app knows about robots, versions and boards
let draw // makes the open page again, if that page follows the boards
let drawn // what it made last time, to see if anything changed
let failed = false // the page couldn't be opened
let busy = false // a button is working, so leave the page alone
let trouble = '' // why 1claw couldn't be asked
let dropped // a file that was dropped on the page

async function api(method, path, body) {
  const isFile = body instanceof Blob
  const response = await fetch(`/api${path}`, {
    method,
    headers: body && { 'content-type': isFile ? 'application/octet-stream' : 'application/json' },
    body: isFile ? body : body && JSON.stringify(body),
  }).catch(() => {
    throw new Error("The app isn't running any more. Start it again in the terminal.")
  })
  const reply = await response.json()
  if (!response.ok) throw new Error(reply.error)
  return reply
}

/* Pages */

const pages = [
  [/^#\/new$/, showNew],
  [/^#\/version\/([a-z0-9]{8})$/, showVersion],
  [/^#\/setup$/, showSetup],
  [/^/, showRobots],
]

async function open() {
  draw = null
  failed = false
  trouble = ''
  dialog.close()
  try {
    await load()
    document.querySelector('.demo').hidden = !state.demo
    const [pattern, show] = pages.find(([pattern]) => pattern.test(location.hash))
    await show(...pattern.exec(location.hash).slice(1))
  } catch (error) {
    failed = true
    main.replaceChildren(title("That didn't work"), problem(error))
  }
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === (location.hash || '#/')) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  document.getElementById('title').focus({ preventScroll: true })
  askAgain()
}

async function load() {
  const before = state
  state = await api('GET', '/state')
  if (before) tellNews(before)
}

// For pages that change by themselves. `make` returns the whole page.
function follow(make) {
  draw = make
  const page = make()
  drawn = page.outerHTML
  main.replaceChildren(page)
}

async function refresh() {
  if (busy) return
  const { hash } = location
  try {
    await load()
    setText('.offline', '')
  } catch (error) {
    return setText('.offline', error.message)
  }
  if (failed) return open()
  if (busy || !draw || location.hash !== hash) return

  const fresh = draw()
  if (fresh.outerHTML === drawn) return
  drawn = fresh.outerHTML
  function change() {
    const focused = document.activeElement.id
    update(main.firstChild, fresh)
    if (document.activeElement === document.body) document.getElementById(focused)?.focus({ preventScroll: true })
  }
  const still = dialog.open || matchMedia('(prefers-reduced-motion: reduce)').matches
  if (still || !document.startViewTransition) change()
  else document.startViewTransition(change).ready.catch(() => {}) // fails if the tab was hidden meanwhile
}

// Changes only what is different, so focus, selected text and typed notes
// survive. Elements that stay also keep their old listeners. What a listener
// needs to know therefore has to be in an attribute, like an id.
function update(old, fresh) {
  if (old.isEqualNode(fresh)) return
  const [before, after] = [[...old.childNodes], [...fresh.childNodes]]
  const sameOutside = old.cloneNode().isEqualNode(fresh.cloneNode())
  if (!sameOutside || before.length !== after.length) return old.replaceWith(fresh)
  before.forEach((child, i) => update(child, after[i]))
}

// The app asks 1claw by itself, but less and less often. Somebody who looks at
// the page wants to know now.
let question
function askAgain() {
  question ??= ask().finally(() => { question = null })
  return question
}

async function ask() {
  const requests = state?.robots.flatMap(({ releases }) => releases).filter(({ state }) => state === 'waiting') ?? []
  if (!requests.length) return
  await Promise.all(requests.map(({ id }) => api('POST', `/releases/${id}/check`)
    .then(() => { trouble = '' }, error => { trouble = error.message })))
  await refresh()
}

function tellNews(before) {
  const old = new Map(before.robots.flatMap(({ releases, boards }) => [...releases, ...boards]).map(item => [item.id, item]))
  const news = []
  for (const { robot, releases, boards } of state.robots) {
    for (const { id, state, version } of releases) {
      if (state === 'approved' && old.get(id)?.state === 'waiting') {
        news.push(`Version ${version} of ${robot} is approved. Boards install it at their next check.`)
        if (location.hash === `#/version/${id}`) location.hash = '#/'
      }
    }
    const updated = boards.filter(({ id, version }) => old.has(id) && old.get(id).version !== version)
    for (const [version, group] of Object.entries(Object.groupBy(updated, board => board.version))) {
      news.push(`${list(group.map(board => board.name))} now ${group.length > 1 ? 'run' : 'runs'} version ${version}.`)
    }
  }
  if (!news.length) return
  setText('.news', news.join(' '))
  clearTimeout(tellNews.timer)
  tellNews.timer = setTimeout(() => setText('.news', ''), 8000)
}

/* Robots */

const NEWEST_SHOWN = 4
const unfolded = new Set() // robots whose old versions are visible

function showRobots() {
  follow(() => state.robots.length
    ? el('div', {}, title('Robots'), el('p', { class: 'lead' }, summary()), el('div', { class: 'lanes' }, state.robots.map(drawLane)))
    : el('div', {},
        title('No robots yet'),
        el('p', { class: 'lead' }, 'Add a few lines to a sketch and flash it over USB once. After that the board shows up here by itself.'),
        el('a', { class: 'button primary', href: '#/setup' }, 'Set up a board')))
}

function summary() {
  const boards = state.robots.flatMap(({ boards }) => boards)
  const current = state.robots.flatMap(lane => lane.boards.filter(board => board.release && board.release === offered(lane)?.id))
  if (!boards.length) return 'No board has checked in yet. Flash one over USB, and it shows up here.'
  if (!current.length) return 'No board runs the newest approved version yet.'
  if (current.length < boards.length) return `${current.length} of ${boards.length} boards ${current.length === 1 ? 'runs' : 'run'} the newest approved version.`
  return boards.length === 1 ? 'Your board runs the newest approved version.' : `All ${boards.length} boards run the newest approved version.`
}

const offered = ({ releases }) => releases.find(({ state, stopped }) => state === 'approved' && !stopped)

function drawLane(lane) {
  const { robot, chip, releases, boards } = lane
  const key = `${robot} ${chip}`
  const newest = offered(lane)
  const approved = releases.filter(({ state }) => state === 'approved')
  const old = approved.slice(NEWEST_SHOWN).filter(({ id }) => !boards.some(board => board.release === id))
  const hidden = old.length > 1 && !unfolded.has(key) ? old : []
  // Of the other requests, only the ones that still matter: newer than everything approved.
  const requests = releases.filter(({ state, version }, i) =>
    state !== 'approved' && !(version <= approved[0]?.version) && releases.findIndex(other => other.version === version) === i)
  const strays = boards.filter(board => !board.approved)

  return el('section', { class: 'lane' },
    el('header', {}, el('h2', {}, robot), el('span', { class: 'chip' }, chip)),
    strays.length > 0 && el('div', { class: 'strays' },
      el('h3', {}, 'Off the track'),
      el('p', {}, strays.length > 1
        ? "These boards run files that weren't approved here, so they probably came over USB."
        : "This board runs a file that wasn't approved here, so it probably came over USB."),
      el('ul', { class: 'boards' }, strays.map(drawBoard))),
    requests.length + approved.length > 0
      ? el('ol', { class: 'track' }, [...requests, ...approved].filter(release => !hidden.includes(release)).map(release =>
          drawStop(release, boards.filter(board => board.release === release.id), release === newest)))
      : el('p', { class: 'quiet' }, 'No version has been released yet.'),
    hidden.length > 0 && el('button', { type: 'button', 'data-robot': key, click: () => { unfolded.add(key); refresh() } }, `Show ${plural(hidden.length, 'older version')}`))
}

const LABELS = {
  waiting: () => 'Waiting for your approval',
  approved: ({ approvedAt, stopped }) => stopped ? 'Stopped' : `Approved ${formatDay(approvedAt)}`,
  rejected: () => 'Rejected',
  expired: () => 'Nobody answered in time',
  cancelled: () => 'Withdrawn',
}

function drawStop(release, boards, isNewest) {
  const { id, robot, version, state, notes } = release
  return el('li', { class: ['stop', state, isNewest && 'newest'].filter(Boolean).join(' ') },
    el('h3', {},
      el('a', { id: `version-${id}`, href: `#/version/${id}`, 'aria-label': `Version ${version} of ${robot}` }, version),
      el('span', {}, LABELS[state](release))),
    el('p', {}, notes),
    boards.length > 0 && el('ul', { class: 'boards' }, boards.map(drawBoard)))
}

function drawBoard(board) {
  const { id, name, version, approved, installing, next, note, seenAt } = board
  const quiet = Date.now() - new Date(seenAt) > 3 * 60_000
  const lines = installing
    ? [quiet ? `Went quiet while installing ${installing}` : `Installing ${installing}…`]
    : [
        !approved && `Version ${version}`,
        next ? !note && `Gets ${next} at its next check` : !approved && `Stays until you release ${version} or higher`,
      ]
  const plate = el('button', { type: 'button', id: `board-${id}`, class: installing && !quiet ? 'plate installing' : 'plate', click: () => showBoard(id) },
    el('strong', {}, name),
    [...lines, `Seen ${ago(seenAt)}`].filter(Boolean).map(line => el('span', {}, line)))
  plate.style.viewTransitionName = `board-${id}` // lets it glide to its new place
  return el('li', {}, plate, note && el('p', { class: 'note' }, note))
}

function showBoard(id) {
  const { robot, chip, boards } = state.robots.find(({ boards }) => boards.some(board => board.id === id))
  const { name, version, code, approved, seenAt } = boards.find(board => board.id === id)
  dialog.replaceChildren(
    el('h2', { id: 'board-name', tabindex: -1, autofocus: true }, name),
    facts({
      Robot: robot,
      Chip: chip,
      Version: `${version}, ${approved ? 'approved in 1claw' : 'not approved here'}`,
      'File code': code || 'Unknown',
      'Board ID': id.match(/../g).join(':'),
      'Last seen': formatTime(seenAt),
    }),
    el('form', { submit: event => submit(event, async values => {
      await api('PUT', `/boards/${id}`, values)
      dialog.close()
    }) },
      field('Name', el('input', { name: 'name', maxlength: 40, value: name, autocomplete: 'off' })),
      el('button', { class: 'primary' }, 'Save')),
    el('div', { class: 'actions' },
      el('button', { type: 'button', click: () => dialog.close() }, 'Close'),
      action('Forget this board', async () => {
        await api('DELETE', `/boards/${id}`)
        dialog.close()
      }, { class: 'danger' })),
    el('p', { class: 'quiet' }, 'Forgetting only removes it from this page. It comes back when it checks in again.'))
  dialog.addEventListener('close', () => document.getElementById(`board-${id}`)?.focus(), { once: true })
  dialog.showModal()
}

/* New version */

function showNew() {
  const input = el('input', { type: 'file', id: 'file', accept: '.bin', change: () => input.files[0] && send(input.files[0]) })
  const reply = el('div', { role: 'alert' })

  async function send(file, sample) {
    reply.replaceChildren()
    try {
      const details = sample ? await api('POST', '/sample') : await api('POST', '/files', file)
      if (reply.isConnected) showDetails(details, sample) // or the person has left
    } catch (error) {
      reply.replaceChildren(problem(error))
      input.value = ''
    }
  }

  main.replaceChildren(el('div', { class: 'narrow' },
    title('New version'),
    state.ready ? '' : el('section', { class: 'notice' }, connectHelp()),
    el('div', { class: 'dropzone' },
      input,
      el('label', { for: 'file', class: 'button primary' }, 'Choose the compiled sketch'),
      el('p', {}, 'or drop it here'),
      state.demo && el('button', { type: 'button', click: () => send(null, true) }, 'Use a sample instead')),
    reply,
    el('p', {}, 'In the Arduino IDE, raise the number in ROBOT(…) and choose Sketch > Export Compiled Binary. The file is in the ', el('code', {}, 'build'), ' folder next to your sketch and ends in ', el('code', {}, '.ino.bin'), '.')))

  if (dropped) {
    send(dropped)
    dropped = null
  }
}

function showDetails({ robot, version, previous, chip, size, file, code }, sample) {
  const boards = state.robots.find(lane => lane.robot === robot && lane.chip === chip)?.boards ?? []
  const takers = boards.filter(board => board.version < version || (board.version === version && board.code !== code))
  main.replaceChildren(el('div', { class: 'narrow' },
    title(`${robot}, version ${version}`),
    facts({
      'Goes to': takers.length ? list(takers.map(board => board.name)) : 'No board so far. Check the name and the chip.',
      Follows: previous ? `Version ${previous}` : 'Nothing, this is the first one',
      Chip: chip,
      Size: formatSize(size),
      'File code': code,
    }),
    el('form', { submit: event => submit(event, async ({ notes }) => {
      const { id } = await api('POST', '/releases', { file, notes })
      location.hash = `#/version/${id}`
    }) },
      field('What changed?', el('textarea', { name: 'notes', rows: 4, maxlength: 500, required: true, placeholder: 'Slows down in tight curves' }, sample && 'Starts faster after the button is pressed.'),
        'You see this in 1claw when you approve.'),
      el('div', { class: 'actions' },
        el('button', { class: 'primary' }, 'Ask for approval'),
        el('button', { type: 'button', click: open }, 'Choose another file'))),
    el('p', { class: 'quiet' }, "1claw gets your note, the robot's name, the version, the chip, the size and the file code. The sketch itself stays on this computer.")))
  document.getElementById('title').focus({ preventScroll: true })
}

/* One version */

const APPROVED_WITH = {
  passkey: ' with a passkey',
  password: ' with the password',
  totp: ' with a code from an authenticator app',
  email_link: ' from the email',
  sms_reply: ' by text message',
}

function showVersion(id) {
  follow(() => {
    const lane = state.robots.find(({ releases }) => releases.some(release => release.id === id))
    if (!lane) return el('div', { class: 'narrow' }, title('There is no such version'), el('a', { class: 'button', href: '#/' }, 'Back to the robots'))
    const release = lane.releases.find(release => release.id === id)
    const parts = { waiting: waitingParts, approved: approvedParts }[release.state] ?? closedParts
    return el('div', { class: 'narrow' }, parts(release, lane))
  })
}

function waitingParts({ id, robot, version, code, expiresAt }) {
  return [
    title('Waiting for your approval'),
    el('p', {}, `Open 1claw and approve “Update ${robot} to version ${version}”. The link in 1claw's email works too.`),
    el('div', { class: 'code' },
      el('span', {}, 'File code'),
      el('strong', {}, code),
      el('span', {}, 'Approve only if 1claw shows the same code.')),
    el('div', { class: 'actions' },
      el('a', { class: 'button primary', id: 'approve', href: state.approveUrl, target: '_blank' }, 'Open 1claw'),
      action('Check again', askAgain, { id: 'check' }, 'Asking 1claw…')),
    trouble && problem({ message: trouble }),
    el('p', { class: 'quiet' }, `You can close this page, but keep the app running. If you approve much later, open the page again, because the app asks 1claw less and less often. The request expires on ${formatTime(expiresAt)}.`),
    action('Withdraw the request', () => api('POST', `/releases/${id}/withdraw`), { id: 'withdraw' }),
  ]
}

function approvedParts(release, lane) {
  const { id, robot, version, notes, code, chip, size, approvedAt, approvedWith, stopped } = release
  const newest = offered(lane)
  const names = lane.boards.filter(board => board.release === id).map(board => board.name)
  const [text, button] = stopped
    ? ['This version is stopped. Boards that run it keep it, and no other board gets it.', 'Offer it again']
    : ['Something wrong with it? Stop it, and no more boards will install it. Boards that already run it keep it until you release a higher version.', 'Stop this version']
  return [
    title(`${robot}, version ${version}`),
    el('p', {}, `Approved in 1claw${APPROVED_WITH[approvedWith] ?? ''} on ${formatTime(approvedAt)}.`),
    el('blockquote', {}, notes),
    facts({ 'Boards with it': names.length ? list(names) : 'None yet', Chip: chip, Size: formatSize(size), 'File code': code }),
    stopped || release === newest
      ? el('section', { class: 'notice' },
          el('p', {}, text),
          action(button, () => api('PUT', `/releases/${id}`, { stopped: !stopped }), stopped ? { id: 'offer' } : { id: 'stop', class: 'danger' }))
      : el('p', { class: 'quiet' }, `Boards get version ${newest?.version} instead. To go back to this one, compile its code again under a higher number and release that.`),
  ]
}

function closedParts({ version, robot, state, notes, file }) {
  const reasons = {
    rejected: 'The request was rejected in 1claw, so no board gets this version.',
    expired: 'Nobody answered the request in time, so no board gets this version.',
    cancelled: 'You withdrew the request, so no board gets this version.',
  }
  return [
    title(`${robot}, version ${version}`),
    el('p', {}, reasons[state]),
    el('form', { submit: event => submit(event, async values => {
      const { id } = await api('POST', '/releases', { file, ...values })
      location.hash = `#/version/${id}`
    }) },
      field('What changed?', el('textarea', { name: 'notes', rows: 4, maxlength: 500, required: true }, notes)),
      el('button', { class: 'primary' }, 'Ask again')),
  ]
}

/* Set up */

async function showSetup() {
  const { approvalId, addresses, problem: reason } = await api('GET', '/setup').catch(error => ({ addresses: [], problem: error }))
  if (location.hash !== '#/setup') return // the person has left
  const code = `#include <WiFi.h>
#include <RobotUpdates.h>

RobotUpdates updates(
  ROBOT("line-robot", 1), // the robot's name and this version
  "${approvalId?.replace('.', '"\n  ".') ?? 'your approval ID'}"
);

void setup() {
  WiFi.begin("your network", "its password");
  updates.check();
}

void loop() {
  // Only while the robot stands still: an update restarts it.
  updates.checkEvery(60);
}
`
  const step = (heading, ...content) => el('li', { class: 'stop' }, el('h2', {}, heading), content)

  main.replaceChildren(el('div', { class: 'narrow' },
    title('Set up'),
    el('ol', { class: 'track steps' },
      step('Connect 1claw',
        !state.ready ? connectHelp()
          : reason ? problem(reason)
          : el('p', {}, 'Your 1claw key works. If you add a passkey in your 1claw settings, the dashboard asks for your fingerprint or PIN when you approve.')),
      step('Add the library',
        el('p', {}, 'Copy the folder ', el('code', {}, 'arduino/RobotUpdates'), ' from this app into the ', el('code', {}, 'libraries'), ' folder of your Arduino sketchbook. It needs the ESP32 boards package 3.3 or newer.')),
      step('Add this to your sketch',
        el('pre', { tabindex: 0 }, code),
        copyButton('Copy the code', code),
        el('p', {}, 'The two long lines are your approval ID. It tells the board whose approval counts, and it is not a secret.')),
      step('Flash it over USB once',
        el('p', {}, 'Every board needs this one time. Keep a partition scheme with OTA, like the default one. A few seconds later the board shows up under Robots.')),
      step('Release new versions here',
        el('p', {}, 'Raise the number in ROBOT(…), choose Sketch > Export Compiled Binary, and drop the ', el('code', {}, '.ino.bin'), ' file on this page.'))),
    el('section', { class: 'notice' },
      el('h2', {}, "If a board doesn't show up"),
      el('ul', {},
        el('li', {}, 'The board and this computer have to be in the same network. University and guest Wi-Fi often keep devices apart. A small router or a hotspot works.'),
        el('li', {}, 'A firewall may block boards. With ufw on Linux, run ', el('code', {}, 'sudo ufw allow 4201'), '. On Windows, allow Node.js when it asks.'),
        addresses.length > 0 && el('li', {}, "Some networks don't let boards search. Then add this computer's address as the third value: ", addresses.map((address, i) => [i ? ' or ' : '', el('code', {}, `"${address}"`)]).flat(), '.'),
        el('li', {}, 'Set Tools > Core Debug Level to Info, and the Serial Monitor shows what the board is doing.')))))
}

function connectHelp() {
  return [
    el('p', {}, 'The app needs a 1claw key before you can release anything.'),
    el('ol', {},
      el('li', {}, 'Create a free account at ', el('a', { href: 'https://1claw.co', target: '_blank' }, '1claw.co'), '.'),
      el('li', {}, 'In its dashboard, open Agents, choose New Agent and keep the default settings. Copy the key at the end: it starts with ', el('code', {}, 'ocv_'), ' and is shown only once.'),
      el('li', {}, 'Copy ', el('code', {}, '.env.example'), ' to ', el('code', {}, '.env'), ', paste the key after ', el('code', {}, 'ONECLAW_AGENT_KEY='), ' and restart the app.')),
  ]
}

/* Small pieces */

const problem = error => el('p', { class: 'problem', role: 'alert' }, error.message)
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
const list = names => new Intl.ListFormat('en-GB').format(names)
const formatSize = size => `${Math.ceil(size / 1024)} KB`
const formatTime = time => new Date(time).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })

function title(text) {
  document.title = text === 'Robots' ? 'Robot Updates' : `${text} – Robot Updates`
  return el('h1', { id: 'title', tabindex: -1 }, text)
}

function setText(selector, text) {
  document.querySelector(selector).textContent = text
}

function formatDay(time) {
  const sameYear = new Date(time).getFullYear() === new Date().getFullYear()
  return new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' })
}

function ago(time) {
  const minutes = Math.floor((Date.now() - new Date(time)) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  if (minutes < 24 * 60) return `${plural(Math.floor(minutes / 60), 'hour')} ago`
  return `${plural(Math.floor(minutes / 60 / 24), 'day')} ago`
}

function facts(values) {
  return el('dl', {}, Object.entries(values).map(([name, value]) => el('div', {}, el('dt', {}, name), el('dd', {}, value))))
}

function field(label, input, hint) {
  input.id = `field-${input.name}`
  return el('div', { class: 'field' }, el('label', { for: input.id }, label), input, hint && el('small', {}, hint))
}

// Runs what a button is for. It can't be pressed twice, and shows its errors.
async function work(button, run, place) {
  place.querySelector('.problem')?.remove()
  button.disabled = busy = true
  let failure
  try {
    await run()
  } catch (error) {
    failure = error
  }
  button.disabled = busy = false
  if (failure) place.append(problem(failure))
  else await refresh()
}

function action(label, run, attributes = {}, whileRunning = label) {
  const button = el('button', { type: 'button', ...attributes, click: async () => {
    button.textContent = whileRunning
    await work(button, run, button.parentElement)
    button.textContent = label
  } }, label)
  return button
}

function copyButton(label, text) {
  return action(label, async () => {
    await navigator.clipboard.writeText(text)
    await new Promise(resolve => setTimeout(resolve, 1500))
  }, {}, 'Copied')
}

function submit(event, run) {
  event.preventDefault()
  const form = event.target
  return work(form.querySelector('button.primary'), () => run(Object.fromEntries(new FormData(form))), form)
}

/* Events */

addEventListener('hashchange', () => { scrollTo(0, 0); open() })

// A compiled sketch can be dropped anywhere, on every page.
const hasFile = event => event.dataTransfer.types.includes('Files')
addEventListener('dragover', event => {
  if (!hasFile(event)) return
  event.preventDefault()
  document.body.classList.add('dragging')
})
addEventListener('dragleave', event => {
  if (!event.relatedTarget) document.body.classList.remove('dragging')
})
addEventListener('drop', event => {
  if (!hasFile(event)) return
  event.preventDefault()
  document.body.classList.remove('dragging')
  dropped = event.dataTransfer.files[0]
  if (location.hash === '#/new') open()
  else location.hash = '#/new'
})

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return
  refresh()
  askAgain()
})
setInterval(() => { if (!document.hidden) refresh() }, 3000)

open()
