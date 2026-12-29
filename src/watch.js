// Waits for the person's decision, so an approval from a phone reaches the
// boards even when nobody has the page open.
import { setTimeout as sleep } from 'node:timers/promises'
import { updateRelease } from './releases.js'

// `patience` is how many seconds 1claw may hold back its answer.
export function createWatcher({ store, oneclaw, patience }) {
  const questions = new Map()

  // Asks once, no matter how many want to know at the same time.
  function check(id) {
    if (!questions.has(id)) {
      const answer = updateRelease(store.release(id), { store, oneclaw, wait: patience })
      questions.set(id, answer.finally(() => questions.delete(id)))
    }
    return questions.get(id)
  }

  // Asks often at first, then less and less, because a free 1claw account has
  // 100 calls a month. The page asks again whenever somebody opens it.
  async function watch(id) {
    for (let pause = 5; store.release(id)?.state === 'waiting'; pause *= 1.5) {
      await check(id).catch(() => {}) // the page shows the reason when it asks
      await sleep(pause * 1000, undefined, { ref: false })
    }
  }

  for (const { id } of store.releases()) watch(id)
  return { check, watch }
}
