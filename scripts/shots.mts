import assert from 'node:assert/strict'
import { chatNode, click, fixtureText, pointerAway, sendDraft, type Pilot, type ShotLocale } from '@miorin/dsh-plugin-shots'

const actionFor = (row: string) => `(${row})?.querySelector('.dshmt-action[data-clock="start"]') ?? null`
const cardFor = (row: string) => `(${row})?.querySelector('[data-dshmt-card]') ?? null`
const bubbleFor = (source: string) => `(() => {
  const container = ${chatNode(source)}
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
  locales: ['zh', 'en'],
  scenes: [{
    id: 'main',
    async capture(page, { locale, pick }) {
      // The mock model answers with the interface language's reply, so the message is its counterpart.
      const translation = fixtureText(locale).reply
      const source = fixtureText(pick('en', 'zh') as ShotLocale).reply
      const row = chatNode(source)
      const action = actionFor(row)
      const card = cardFor(row)
      const bubble = bubbleFor(source)
      await sendDraft(page, source)
      await page.waitFor(`Boolean((${chatNode(translation)}) && (${action}))`)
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
        if (!msgBubble || panel?.dataset.state !== 'done' || body !== ${JSON.stringify(translation)}
          || !target?.includes(${JSON.stringify(pick('中文', 'English'))}) || model !== 'Fixture model'
          || button?.getAttribute('aria-expanded') !== 'true' || button.getAttribute('aria-controls') !== panel.id) return false
        return { source: msgBubble.innerText.trim(), target, model, translation: body, state: panel.dataset.state }
      })()`)
      assert.equal((rendered as { source?: string }).source, source)
      return { finder: row, frame: [bubble, action, card], padding: 14, witness: { rendered } }
    },
  }],
}

export default pilot
