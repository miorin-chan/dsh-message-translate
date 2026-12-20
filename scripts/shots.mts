import assert from 'node:assert/strict'
import { chatNode, click, fixtureReply, pointerAway, sendDraft, type Pilot } from '@miorin/dsh-plugin-shots'

const source = 'Confirm the interface and screenshots first, then prepare the release notes.'
const row = chatNode(source)
const action = `(${row})?.querySelector('.dshmt-action[data-clock="start"]') ?? null`
const card = `(${row})?.querySelector('[data-dshmt-card]') ?? null`
const bubble = `(() => {
  const container = ${row}
  if (!container) return null
  const rowWidth = container.getBoundingClientRect().width
  const candidates = [...container.querySelectorAll('*')].filter(el => {
    if (el.closest('[data-clock="start"], [data-dshmt-card]')) return false
    if (el.innerText?.trim() !== ${JSON.stringify(source)}) return false
    const bg = getComputedStyle(el).backgroundColor
    const rect = el.getBoundingClientRect()
    return bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent' && rect.width > 0 && rect.width < rowWidth - 16
  })
  return candidates.at(-1) ?? null
})()`

const pilot: Pilot = {
  scenes: [{
    id: 'main',
    async capture(page) {
      await sendDraft(page, source)
      await page.waitFor(`Boolean((${chatNode(fixtureReply)}) && (${action}))`)
      assert.notEqual(await page.hover(row), 'not-found')
      await click(page, action, 'inline Translate button')
      await page.eval('document.activeElement?.blur?.()')
      await pointerAway(page)
      const rendered = await page.waitFor(`(() => {
        const panel = ${card}
        const button = ${action}
        const msgBubble = ${bubble}
        const body = panel?.querySelector('.dshmt-markdown')?.innerText.trim()
        const target = panel?.querySelector('.dshmt-lang-btn')?.innerText.trim()
        const model = panel?.querySelector('.dshmt-model')?.innerText.trim()
        if (!msgBubble || panel?.dataset.state !== 'done' || body !== ${JSON.stringify(fixtureReply)}
          || !target?.includes('中文') || model !== 'Fixture model'
          || button?.getAttribute('aria-expanded') !== 'true' || button.getAttribute('aria-controls') !== panel.id) return false
        return { source: msgBubble.innerText.trim(), target, model, translation: body, state: panel.dataset.state }
      })()`)
      assert.equal((rendered as { source?: string }).source, source)
      return { finder: row, frame: [bubble, action, card], padding: 14, witness: { rendered } }
    },
  }],
}

export default pilot
