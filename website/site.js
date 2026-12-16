const film = document.querySelector('dialog')
const player = film.querySelector('video')
const watch = document.querySelector('.watch')

if (film.showModal) {
  watch.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const portrait = matchMedia('(orientation: portrait) and (max-width: 900px)').matches
    player.classList.toggle('portrait', portrait)
    const source = portrait ? 'assets/your-file-portrait.mp4' : watch.getAttribute('href')
    if (player.getAttribute('src') !== source) player.src = source
    film.showModal()
    // Keep native controls available if the browser blocks playback.
    player.play().catch(() => {})
  })
  film.querySelector('.close').addEventListener('click', () => film.close())
  film.addEventListener('click', event => {
    if (event.target === film) film.close()
  })
  film.addEventListener('close', () => {
    player.pause()
    player.currentTime = 0
  })
}

for (const block of document.querySelectorAll('.command')) {
  const copy = block.querySelector('button')
  const commands = block.querySelector('code')
  const message = block.querySelector('[role="status"]')
  copy.hidden = false
  let reset
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(commands.textContent)
      message.textContent = 'Copied'
    } catch {
      window.getSelection().selectAllChildren(commands)
      message.textContent = 'Text selected'
    }
    clearTimeout(reset)
    reset = setTimeout(() => { message.textContent = '' }, 2000)
  })
}

// Change only the assistant. The example file and its totals stay the same.
const models = document.querySelector('.models')
const modelName = document.getElementById('model-name')
models.hidden = false
for (const button of models.querySelectorAll('button')) {
  button.addEventListener('click', () => {
    models.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false')
    button.setAttribute('aria-pressed', 'true')
    modelName.textContent = button.textContent.trim()
    const answer = document.getElementById('same-file')
    answer.focus({ preventScroll: true })
    answer.scrollIntoView({ block: 'center' })
  })
}

// Give the second line the same small pause as the film. The full story is
// visible by default, including when someone jumps straight past this panel.
if ('IntersectionObserver' in window && matchMedia('(prefers-reduced-motion: no-preference)').matches) {
  const reveal = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      document.querySelector('#change span').animate(
        [{ opacity: 0 }, { opacity: 1 }],
        { delay: 550, duration: 120, fill: 'backwards' },
      )
      reveal.disconnect()
    }
  })
  reveal.observe(document.getElementById('change'))
}
