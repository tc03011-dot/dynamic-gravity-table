import './style.css'

if (new URLSearchParams(location.search).get('mode') === 'sculpt') {
  void import('./sculpt/sculptMode.js').then(({ mountSculptMode }) => {
    const dispose = mountSculptMode(document.querySelector('#app'))
    if (import.meta.hot) import.meta.hot.dispose(dispose)
  })
} else {
  const link = document.createElement('a')
  link.className = 'mode-link'
  link.href = '?mode=sculpt'
  link.textContent = '조형 모드'
  document.querySelector('#app').append(link)
  void import('./main.js')
}
