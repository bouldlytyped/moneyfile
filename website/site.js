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

const copy = document.querySelector('#copy')
if (navigator.clipboard) {
  copy.hidden = false
  const message = copy.querySelector('span')
  const commands = document.querySelector('code')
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
    reset = setTimeout(() => { message.textContent = 'Copy' }, 2500)
  })
}

// Each step uses the same illustrative file. No accounts, chat or network calls.
const steps = [
  {
    agent: 'You',
    report: '“Always count Alder Market as groceries.”',
    action: 'Save rule to file',
    amount: '−$58.20',
    category: 'Uncategorized',
  },
  {
    agent: 'AI assistant',
    report: 'Rule saved in family.moneyfile. Alder Market → Groceries.',
    action: 'Switch to a local model',
    amount: '−$58.20',
    category: 'Groceries',
  },
  {
    agent: 'Local model',
    report: 'Your saved rule put a new $32.40 purchase from Alder Market in groceries.',
    action: 'Replay example',
    amount: '−$32.40',
    category: 'Groceries',
  },
]
const demo = document.querySelector('.demo')
const advance = demo.querySelector('.advance')
let current = 0
function showStep() {
  const step = steps[current]
  const row = demo.querySelector('.market')
  row.cells[1].textContent = step.amount
  row.cells[2].textContent = step.category
  demo.querySelector('.agent').textContent = step.agent
  demo.querySelector('.report').textContent = step.report
  advance.querySelector('span').textContent = step.action
}
showStep()
advance.hidden = false
advance.addEventListener('click', () => {
  current = (current + 1) % steps.length
  showStep()
})
