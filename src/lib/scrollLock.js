/*
 * 全域背景捲動鎖（永久規則）：
 * 任何子頁面／彈窗（原生 <dialog>、SweetAlert2）打開時，背景頁面都不能跟著滑動
 * （iOS／PWA 也一樣），只能滑動目前打開的那一頁。
 *
 * 作法：替 html／body 加上 .modal-scroll-lock（style.css 會把 body 固定住、
 * 記住原本的捲動位置），全部關掉後再移除並還原原本的捲動位置。
 * 用 MutationObserver 監看所有 dialog[open] 與 body 的 class，
 * 以後新增任何對話框都會自動套用，不用另外呼叫。
 */
let locked = false
let savedY = 0
let dialogObserver = null
let bodyObserver = null

function overlayOpen() {
  if (document.querySelector('dialog[open]')) return true
  /* SweetAlert2 彈窗（打開時 body 會加 swal2-shown） */
  if (document.body.classList.contains('swal2-shown')) return true
  return false
}

/** 重新檢查現在有沒有彈窗開著，據此鎖住／解鎖背景（可手動呼叫，MutationObserver 也會自動呼叫） */
export function syncScrollLock() {
  const open = overlayOpen()
  if (open && !locked) {
    savedY = window.scrollY || document.documentElement.scrollTop || 0
    document.documentElement.classList.add('modal-scroll-lock')
    document.body.classList.add('modal-scroll-lock')
    document.body.style.top = `-${savedY}px`
    locked = true
  } else if (!open && locked) {
    locked = false
    document.documentElement.classList.remove('modal-scroll-lock')
    document.body.classList.remove('modal-scroll-lock')
    document.body.style.top = ''
    window.scrollTo(0, savedY)
  }
}

export function initScrollLock() {
  syncScrollLock()
  if (!dialogObserver) {
    dialogObserver = new MutationObserver(syncScrollLock)
    dialogObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    })
  }
  if (!bodyObserver) {
    bodyObserver = new MutationObserver(syncScrollLock)
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  }
}

export function stopScrollLock() {
  dialogObserver?.disconnect()
  bodyObserver?.disconnect()
  dialogObserver = null
  bodyObserver = null
  syncScrollLock()
}
