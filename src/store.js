// Plain files in one private folder, because compiled sketches can contain
// Wi-Fi passwords.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (file, otherwise) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : otherwise

// Goes through a temporary file, so a crash can't leave half a file behind.
function write(file, content) {
  writeFileSync(`${file}.tmp`, content)
  renameSync(`${file}.tmp`, file)
}

const writeJson = (file, value) => write(file, `${JSON.stringify(value, null, 2)}\n`)

export function openStore(folder) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  for (const name of ['releases', 'files']) mkdirSync(join(folder, name), { recursive: true })

  const releaseFile = id => join(folder, 'releases', `${id}.json`)
  const boardsFile = join(folder, 'boards.json')
  const setupFile = join(folder, 'setup.json')
  const firmwareFile = name => join(folder, 'files', `${name}.bin`)

  const store = {
    releases: () => readdirSync(join(folder, 'releases'))
      .filter(name => name.endsWith('.json'))
      .map(name => read(join(folder, 'releases', name)))
      .sort((a, b) => b.version - a.version || b.createdAt.localeCompare(a.createdAt)),
    release: id => read(releaseFile(id)),
    saveRelease: release => writeJson(releaseFile(release.id), release),

    // Compiled files are named after their fingerprint. Returns the path, if there is such a file.
    file: name => /^[\w-]{43}$/.test(name) && existsSync(firmwareFile(name)) ? firmwareFile(name) : undefined,
    saveFile: (name, bytes) => write(firmwareFile(name), bytes),
    removeUnusedFiles() {
      const used = store.releases().map(release => `${release.file}.bin`)
      for (const name of readdirSync(join(folder, 'files'))) {
        if (!used.includes(name)) rmSync(join(folder, 'files', name))
      }
    },

    boards: () => Object.values(read(boardsFile, {})),
    board: id => store.boards().find(board => board.id === id),
    saveBoard: board => writeJson(boardsFile, { ...read(boardsFile, {}), [board.id]: board }),
    removeBoard(id) {
      const { [id]: removed, ...others } = read(boardsFile, {})
      writeJson(boardsFile, others)
    },

    setup: () => read(setupFile),
    saveSetup: setup => writeJson(setupFile, setup),
  }
  return store
}
