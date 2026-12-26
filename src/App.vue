<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import RecordCard from './components/RecordCard.vue'
import ShowcaseCard from './components/ShowcaseCard.vue'
import DecimenPanel from './components/DecimenPanel.vue'
import { addAlias, blobToBase64, fromBackup, mergeRecords, normalizeName, remapRecords, resolvePersons, toBackup } from './lib/backup.js'
import { del, getAll, put } from './lib/db.js'
import { compressImage, extFromMime, fileToStored, heicToJpeg, isHeic, readImageTime, sniffImageType, storedToFile } from './lib/image.js'
import { hashFile } from './lib/md5.js'
import {
  findImageOwner,
  imageCount,
  imageHashes,
  MAIN_ID,
  promoteImage,
  recordImages,
  removeImage,
} from './lib/images.js'
import {
  clampMarkOpacity,
  createPersonMark,
  createTextMark,
  DEFAULT_NEW_MARK_COLOR,
  DEFAULT_NEW_MARK_OPACITY,
  DEFAULT_NEW_MARK_TEXT_COLOR,
  MARK_TEXT_MAX,
  markColorFor,
  markLabel,
  MAX_MARK_OPACITY,
  MIN_MARK_OPACITY,
  moveMarkBy,
  normalizeHexColor,
  normalizeMarkDefaults,
  normalizeMarks,
  PERSON_MARK,
  PICKER_COLORS,
  scaleMarkByFactor,
  scaleMarkFromDistance,
  setMarkColor,
  setMarkOpacity,
} from './lib/marks.js'
import {
  equalSplitRows,
  evalAmountExpression,
  formatAmount,
  normalizeSplitDraftRows,
  normalizeSplits,
  pruneSplits,
  remapSplitPersons,
  SPLIT_CONTENT_MAX,
  SPLIT_EXPR_MAX,
  splitsFromDraftRows,
  validateSplitDraft,
} from './lib/splits.js'
import { mergeParsed, parsePaymentText, pickDate, pickDefaultAmount, preloadOcr, recognizePasses } from './lib/ocr.js'
/* 對話框統一走 src/lib/dialog.js（SweetAlert2，樣式在 style.css） */
import { askChecklist, askConfirm, askText, askTextWithList, pickFromList, warn } from './lib/dialog.js'
import {
  keepNoteCategories,
  moveNoteCategory,
  noteKey,
  normalizeNoteCategories,
  removeNoteCategory,
  renameNoteCategory,
  seedNoteCategories,
} from './lib/notes.js'
import { recordCells, recordsToText } from './lib/textExport.js'
import {
  DEFAULT_EXPORT_RULES,
  describeRules,
  EXPORT_FIELDS,
  fieldName,
  findIncomplete,
  incompleteMessage,
  missingFieldKeys,
  normalizeRules,
} from './lib/validate.js'
import { missingPersonIds, personNameSnapshot, recordsUsingPerson, restoreMissingPersons } from './lib/persons.js'
import { buildShareQuery, fmtDateTime, labelBySource, parseShareParams, safeFileNamePart, searchFromText, shareLinkKey, toAmountText, uid } from './lib/util.js'
import { imageExportName, uniqueExportName } from './lib/imageExport.js'
import { initScrollLock, stopScrollLock, syncScrollLock } from './lib/scrollLock.js'
import { zipStore } from './lib/zip.js'
import {
  DEFAULT_SHEET_NAME,
  cleanSheetName,
  makeSheet,
  nextSheetSeq,
  sheetCardTitle,
  sheetOf,
  sortSheets,
  uniqueSheetName,
} from './lib/sheets.js'

/* ---------- 分頁 ----------
 * 一個分頁＝一組「人物 ＋ 付款記錄」；其他設定（顏色、匯出規則、備注分類…）共用。
 * records／persons 這兩個 ref 永遠只裝「目前分頁」的資料，所以下面所有既有的
 * 邏輯（辨識、卡片、匯出、螢光黃…）都不用改。
 */
const sheets = ref([])
const currentSheetId = ref('')
const currentSheet = computed(
  () => sheets.value.find((s) => s.id === currentSheetId.value) ?? sheets.value[0] ?? null,
)
/* 主畫面最上面的大標題：只有一個分頁時是「付款記錄」，多個分頁時帶上分頁名稱 */
const pageTitle = computed(() => sheetCardTitle(sheets.value, currentSheetId.value))

/* ---------- 人物 ---------- */
const persons = ref([])
const selfPerson = computed(() => persons.value.find((p) => p.isSelf) ?? null)
const defaultPayerId = computed(() => selfPerson.value?.id ?? persons.value[0]?.id ?? '')

const personDialogEl = ref(null)
const draft = ref({ id: null, name: '', isSelf: false, aliasesText: '' })
const err = ref('')

/**
 * 開人物視窗。
 * showModal() 會自己找第一個可以聚焦的元素（在 iPhone 上就是名稱輸入框），
 * 手機一開就跳鍵盤很干擾，所以焦點改放在對話框本身——用 Tab 還是進得去輸入框。
 */
function openPersonDialog() {
  nextTick(() => {
    const dialog = personDialogEl.value
    dialog?.showModal()
    dialog?.focus?.()
  })
}

function openCreatePerson() {
  draft.value = { id: null, name: '', isSelf: persons.value.length === 0, aliasesText: '' }
  mergeTargetId.value = ''
  err.value = ''
  openPersonDialog()
}

function openEditPerson(person) {
  draft.value = {
    id: person.id,
    name: person.name,
    isSelf: person.isSelf,
    aliasesText: (person.aliases ?? []).join('、'),
  }
  mergeTargetId.value = ''
  err.value = ''
  openPersonDialog()
}

/** 這個人物被記錄用到的次數，分開算付款人與受益人 */
function personUsage(id) {
  let payer = 0
  let beneficiary = 0
  for (const r of records.value) {
    if (r.payerId === id) payer++
    if ((r.beneficiaryIds ?? []).includes(id)) beneficiary++
  }
  return { payer, beneficiary }
}

function parseAliases(text) {
  const seen = new Set()
  const out = []
  for (const part of String(text ?? '').split(/[,，、;；]/)) {
    const clean = part.trim().replace(/\s+/g, ' ')
    const key = normalizeName(clean)
    if (!clean || seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

function savePerson() {
  const name = draft.value.name.trim()
  if (!name) return (err.value = '請輸入名稱')

  const aliases = parseAliases(draft.value.aliasesText).filter(
    (a) => normalizeName(a) !== normalizeName(name),
  )

  /* 名字與別名是匯入時的比對依據，不能有兩個人搶同一個寫法 */
  const keys = new Set([name, ...aliases].map(normalizeName))
  const clash = persons.value.some(
    (p) =>
      p.id !== draft.value.id &&
      [p.name, ...(p.aliases ?? [])].some((n) => keys.has(normalizeName(n))),
  )
  if (clash) return (err.value = '這個名字或別名已經有其他人物在用了')

  if (draft.value.isSelf) persons.value.forEach((p) => (p.isSelf = false))

  if (draft.value.id) {
    Object.assign(persons.value.find((p) => p.id === draft.value.id), {
      name,
      isSelf: draft.value.isSelf,
      aliases,
    })
  } else {
    persons.value.push({ id: uid(), name, isSelf: draft.value.isSelf, aliases })
  }
  personDialogEl.value.close()

  /* 如果是因為「還沒有自己」才被叫來新增人物，補完就繼續原本的動作 */
  const action = pendingAction
  pendingAction = null
  if (action && persons.value.some((p) => p.isSelf)) action()
}

async function removePerson(person) {
  /* 記錄還在用他（付錢人或受益人）就不能刪，不然那些記錄會變成找不到人 */
  const used = recordsUsingPerson(records.value, person.id)
  if (used.length) {
    const { payer, beneficiary } = personUsage(person.id)
    await warn(
      `「${person.name}」不能刪除`,
      `還有 ${used.length} 筆記錄用到（付款人 ${payer} 筆、受益人 ${beneficiary} 筆）。\n` +
        '如果不再需要這位，請先把那些記錄改成別人。',
    )
    return
  }

  const ok = await askConfirm({
    title: `確定要刪除「${person.name}」嗎？`,
    text: '這位人物沒有被任何記錄用到，刪除後不會影響現有記錄。',
    confirmText: '刪除',
    icon: 'warning',
  })
  if (!ok) return

  persons.value = persons.value.filter((p) => p.id !== person.id)
  /* 保險：記錄裡指向他的欄位也要清掉，避免留下無效的 id */
  records.value.forEach((r) => {
    if (r.payerId === person.id) r.payerId = defaultPayerId.value
    r.beneficiaryIds = r.beneficiaryIds.filter((id) => id !== person.id)
    /* 分配列裡如果還有這個人，一起清掉（防禦性） */
    if (r.splits?.length) r.splits = pruneSplits(r.splits, r.beneficiaryIds)
    if (r.splitDraft?.length) {
      r.splitDraft = r.splitDraft.map((row) => ({
        ...row,
        beneficiaryIds: (row.beneficiaryIds ?? []).filter((id) => id !== person.id),
      }))
    }
  })
}

/* 人物列上的「N 筆」標籤：一眼看出誰被記錄用到（也就不能刪） */
const usedCount = (person) => recordsUsingPerson(records.value, person.id).length

/*
 * iPhone：在畫面上連點兩下，Safari 會把整個畫面放大。
 * touch-action: manipulation 在 Safari 只認手指底下那一個元素（不會往上找），
 * 遇到 disabled 的按鈕或某些非互動元素時還是照樣放大，所以這裡統一處理：
 * 「同一個位置在 350 毫秒內被點第二下」就把那一下的預設行為擋掉。
 * 有滑動過（捲動結束順手點一下）、或手指不只一隻（雙指縮放）都不算，
 * 正常操作不會被吃掉。
 */
const DOUBLE_TAP_MS = 350
const DOUBLE_TAP_PX = 24
let lastTap = { at: 0, x: 0, y: 0 }
let gestureMoved = false
/* 預設 1：真的收到 touchstart 才會被改寫，這樣少收到一個事件也不會整組失效 */
let gestureTouches = 1

function onTouchStart(event) {
  gestureMoved = false
  gestureTouches = event.touches?.length ?? 1
}

/*
 * 兩件事：
 *   1. 標記「這一下有滑動」（捲動結束順手點一下不算連點）
 *   2. 兩指以上＝雙指縮放：整頁一律擋掉，只有「看圖」那張圖例外
 *      （touch-action 在 iOS 上不一定擋得住，直接 preventDefault 最實在）
 */
function onTouchMove(event) {
  gestureMoved = true
  if ((event.touches?.length ?? 0) > 1 && !event.target?.closest?.('.viewer')) {
    event.preventDefault()
  }
}

function onTouchEnd(event) {
  const touch = event.changedTouches?.[0]
  const now = Date.now()
  const gap = now - lastTap.at
  const sameSpot =
    !!touch &&
    Math.abs(touch.clientX - lastTap.x) <= DOUBLE_TAP_PX &&
    Math.abs(touch.clientY - lastTap.y) <= DOUBLE_TAP_PX
  const isTap =
    !gestureMoved &&
    gestureTouches <= 1 &&
    (event.changedTouches?.length ?? 0) === 1 &&
    (event.touches?.length ?? 0) === 0

  /* 只有「乾淨的一下」才記成上一次點擊，滑動結束那一下不算 */
  if (isTap && touch) lastTap = { at: now, x: touch.clientX, y: touch.clientY }
  if (!isTap || !sameSpot || gap > DOUBLE_TAP_MS) return
  event.preventDefault()
}

/*
 * 手動套用分享連結：貼上的內容會存在本機（settings 的 shareLinkText），
 * 使用者沒有改的話就一直在輸入框裡，連「重置」也不會清掉。
 */
const linkInput = ref('')

function applyLinkInput() {
  const search = searchFromText(linkInput.value)
  const { names, currency, notes } = parseShareParams(search)
  if (!names.length && !currency && !notes.length) {
    backupNotice.value =
      '這個連結裡沒有可用的人物、幣別或備注分類。要像這樣：…?persons=Vincent,Ben&currency=CNY&notes=吃_早餐'
    return
  }

  const result = applyShareParams(search, true)
  if (!result.added.length && !result.currencySet && !result.notesAdded.length) {
    backupNotice.value = `連結裡的內容都已經有了（${[...names, currency, ...notes].filter(Boolean).join('、')}）`
  }
}

/**
 * 生成分享連結：把「現在的人物、預設幣別、備注分類」做成連結，
 * 填進下面的框（可以自己再改或複製）並順便複製到剪貼簿。
 */
async function generateShareLink() {
  const query = buildShareQuery({
    persons: persons.value,
    currency: defaultCurrency.value,
    notes: noteCategories.value,
  })
  if (!query) {
    warn('還沒有可以分享的內容', '先新增人物、選預設幣別或建立備注分類，再按「生成」。')
    return
  }
  const url = `${location.origin}${location.pathname}?${query}`
  linkInput.value = url
  const { names, currency, notes } = parseShareParams(`?${query}`)
  const parts = [
    names.length ? `${names.length} 位人物` : '',
    currency ? `幣別 ${currency}` : '',
    notes.length ? `${notes.length} 個備注分類` : '',
  ].filter(Boolean)
  let copied = false
  try {
    await navigator.clipboard.writeText(url)
    copied = true
  } catch {
    /* 沒有 https 或沒有權限：還是把連結留在框裡讓使用者自己複製 */
  }
  backupNotice.value =
    `已生成連結（${parts.join('、')}）${copied ? '並複製到剪貼簿' : '，請從下面的框複製'}。`
}

/**
 * 複製分享連結：把框裡的內容複製到剪貼簿（框裡沒東西就提示先「生成」或貼上）。
 */
async function copyShareLink() {
  const text = linkInput.value.trim()
  if (!text) {
    warn('框裡還沒有連結', '先按「生成」做一個，或貼上別人給你的分享連結，再按「複製」。')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    backupNotice.value = '已複製分享連結到剪貼簿。'
  } catch {
    backupNotice.value = '這個瀏覽器不能自動複製（Web Share／剪貼簿要 https 或 localhost），請長按上面的框自己複製。'
  }
}

/* ---------- 還沒有「自己」就先問 ---------- */
const selfDialogEl = ref(null)
const selfChoice = ref('')
let pendingAction = null

/** 上傳圖片、貼上圖片、新增記錄之前都要先確定「自己」是誰 */
function requireSelf(action) {
  if (persons.value.some((p) => p.isSelf)) {
    action()
    return
  }

  pendingAction = action
  if (!persons.value.length) {
    /* 連人物都沒有，先新增；第一個人物預設就會勾「這是我自己」 */
    openCreatePerson()
    return
  }

  selfChoice.value = ''
  nextTick(() => selfDialogEl.value.showModal())
}

function confirmSelf() {
  const chosen = persons.value.find((p) => p.id === selfChoice.value)
  if (!chosen) return

  persons.value.forEach((p) => (p.isSelf = false))
  chosen.isSelf = true
  /* 之前還沒有「自己」時建立的記錄，付錢人是空的，一起補上 */
  records.value.forEach((r) => {
    if (!r.payerId) r.payerId = chosen.id
  })

  selfDialogEl.value.close()
  const action = pendingAction
  pendingAction = null
  action?.()
}

/* 取消（或按 Esc 關掉）就放棄原本的動作 */
function onSelfDialogClose() {
  if (!pendingAction) return
  pendingAction = null
  backupNotice.value = '已取消：請先設定誰是「自己」'
}

/* ---------- 合併重複的人物（放在「修改人物」的視窗裡） ---------- */
const mergeTargetId = ref('')
const otherPersons = computed(() => persons.value.filter((p) => p.id !== draft.value.id))

/** 把正在修改的這個人合併到選好的另一個人 */
async function mergeInto() {
  const source = persons.value.find((p) => p.id === draft.value.id)
  const target = persons.value.find((p) => p.id === mergeTargetId.value)
  if (!source || !target) return

  /*
   * 原生 <dialog showModal> 在最上層，SweetAlert2 是普通元素，開著的話會被蓋住，
   * 所以先關掉修改視窗再問；取消就把它開回來。
   */
  personDialogEl.value?.close()

  const ok = await askConfirm({
    title: `把「${source.name}」合併到「${target.name}」？`,
    text:
      `記錄裡的付款人與受益人都會改成「${target.name}」，` +
      `「${source.name}」會變成別名，之後匯入同樣的寫法會自動對上。合併後無法復原。`,
    confirmText: '合併',
    icon: 'warning',
  })
  if (!ok) {
    /* 取消就回到修改視窗，讓使用者可以改別的 */
    openPersonDialog()
    return
  }

  records.value.forEach((r) => {
    if (r.payerId === source.id) r.payerId = target.id
    r.beneficiaryIds = [...new Set(r.beneficiaryIds.map((id) => (id === source.id ? target.id : id)))]
    /* 金額分配列裡的人物 id 也要一起換過去（含未完成草稿） */
    const personMap = new Map([[source.id, target.id]])
    if (r.splits?.length) r.splits = remapSplitPersons(r.splits, personMap)
    if (r.splitDraft?.length) r.splitDraft = remapSplitPersons(r.splitDraft, personMap)
  })

  /* 看圖上的「人物標記」也要跟著換成合併後的人物（名字與顏色一起更新；
     使用者自己改過的顏色不要被蓋掉） */
  const remapMarks = (marks) => {
    for (const m of marks ?? []) {
      if (m.kind === PERSON_MARK && m.personId === source.id) {
        const wasDefault = m.color === markColorFor(source.id)
        m.personId = target.id
        m.personName = target.name
        if (wasDefault) m.color = markColorFor(target.id)
      }
    }
  }
  records.value.forEach((r) => {
    remapMarks(r.marks)
    for (const img of r.extraImages ?? []) remapMarks(img.marks)
  })

  /* 被合併的名字與它的別名，全部變成目標人物的別名 */
  addAlias(target, source.name)
  for (const alias of source.aliases ?? []) addAlias(target, alias)
  if (source.isSelf) target.isSelf = true
  persons.value = persons.value.filter((p) => p.id !== source.id)

  personDialogEl.value.close()
  backupNotice.value = `已把「${source.name}」合併到「${target.name}」`
}

/* ---------- 記錄 ---------- */
const records = ref([])
const fileInputEl = ref(null)
const storageError = ref('')

/*
 * 使用者一修改這筆記錄就標 userEdited（美麗卡片模式用來隱藏「已辨識／未辨識」）。
 * 以「可編輯欄位的簽章」比對：OCR 自己寫入的結果會同步更新 base，不算使用者修改。
 */
const EDIT_FIELDS = [
  'payerId',
  'beneficiaryIds',
  'amount',
  'currency',
  'paidAtText',
  'note',
  'splits',
  'splitDraft',
]
const editSignature = (r) => JSON.stringify(EDIT_FIELDS.map((k) => r?.[k] ?? null))
const editBase = new Map()
watch(
  records,
  () => {
    for (const r of records.value) {
      if (r.userEdited) continue
      const sig = editSignature(r)
      if (editBase.has(r.id)) {
        if (editBase.get(r.id) !== sig) r.userEdited = true
      } else {
        editBase.set(r.id, sig)
      }
    }
  },
  { deep: true },
)

let seqCounter = 0
const nextSeq = () => ++seqCounter
const stamp = () => fmtDateTime(Date.now()).replace(/[-: ]/g, '')

/*
 * 手動新增的記錄標題：手動新增1、手動新增2…
 * 號碼照「建立順序」重新排：刪掉中間那一筆，後面的會往前補
 * （1、2、3、4 刪掉 2 → 變成 1、2、3；下一個新增的是 4），見 renumberManualRecords。
 */
const MANUAL_PREFIX = '手動新增'
let manualCounter = 0
const MANUAL_NAME_RE = /^手動新增([0-9]+)$/
const nextManualName = () => `${MANUAL_PREFIX}${++manualCounter}`

/** 把「手動新增」的記錄照建立順序重新編號（刪除後補號碼、舊資料也順一次） */
function renumberManualRecords() {
  const manuals = records.value
    .filter((r) => MANUAL_NAME_RE.test(r.fileName ?? ''))
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  manuals.forEach((r, i) => {
    const name = `${MANUAL_PREFIX}${i + 1}`
    if (r.fileName !== name) r.fileName = name
  })
  manualCounter = manuals.length
}

/* 預設幣別：還沒上傳任何圖片也可以先選 */
const STANDARD_CURRENCIES = ['CNY', 'MOP', 'HKD', 'USD', 'TWD', 'JPY', 'EUR', 'GBP', 'SGD', 'AUD']
const defaultCurrency = ref('')
const currencyOptions = computed(() => {
  const set = new Set(STANDARD_CURRENCIES)
  records.value.forEach((r) => r.amounts?.forEach((a) => a.currency && set.add(a.currency)))
  return [...set].sort()
})

/* 自己上傳與手動新增的記錄，來源名稱 */
const DEFAULT_SOURCE = '本機'

function baseRecord() {
  return {
    id: uid(),
    seq: nextSeq(),
    /* 這筆記錄加進 App 的時間（記錄卡片上顯示的「剛剛／幾分鐘前」就是用它） */
    createdAt: Date.now(),
    source: DEFAULT_SOURCE,
    hash: '',
    fileName: '',
    file: null,
    url: '',
    fileTime: 0,
    fileTimeSource: 'file',
    ocrStatus: 'none',
    ocrProgress: 0,
    ocrText: '',
    ocrError: '',
    amounts: [],
    currency: '',
    currencyLocked: false,
    amount: '',
    paidAtText: '',
    paidAtManual: false,
    /* 鎖定：欄位、受益人、重新辨識、補圖全部停用（圖片還是可以放大看） */
    locked: false,
    /* 鎖定過一次之後，「這張圖有多個金額，用哪一個？」就不再出現 */
    amountChooserOff: false,
    /* 同一個記錄的其他圖片（主要圖片在 file／url，這裡放後期補上的） */
    extraImages: [],
    /* 看圖標記（主要圖片用的；附加圖片的標記放在各自的 extraImages[i].marks） */
    marks: [],
    /* 受益人金額分配（splits）：空陣列＝沒有分配，主頁不顯示金額小標籤、匯出維持一列 */
    splits: [],
    payerId: defaultPayerId.value,
    beneficiaryIds: [],
    note: '',
  }
}

function newRecord(file, time, hash) {
  return {
    ...baseRecord(),
    hash,
    fileName: file.name,
    file,
    url: URL.createObjectURL(file),
    fileTime: time.ms,
    fileTimeSource: time.source,
    /* 暫停 OCR 時上傳的圖直接標成「已跳過辨識」 */
    ocrStatus: pauseOcr.value ? 'skipped' : 'pending',
  }
}

/**
 * 沒有圖片也能先開一筆，金額與時間自己填。
 * 付款時間一開始就等於「建立這筆的時間」，使用者再自己改。
 */
function addBlankRecord() {
  requireSelf(() => {
    const rec = baseRecord()
    rec.fileName = nextManualName()
    rec.paidAtText = fmtDateTime(rec.createdAt)
    records.value.push(rec)
  })
}

const revoke = (url) => {
  if (url) URL.revokeObjectURL(url)
}

/**
 * 分享連結帶入人物與幣別，例如：
 *   /?persons=Vincent,Ben,Ken&currency=CNY
 * 已經有的人（含別名比對）直接沿用，不會重複建立。
 * 同一組名單只套用一次：之後使用者就算把人物刪掉，重新整理也不會自動加回來
 * （要重新套用同一個連結，得先按「重置」把資料清掉）。
 */
/**
 * 網址上的參數來源。
 * iOS 把網站加到主畫面時只會保留 start_url（見 manifest.json 的說明），
 * 一般查詢字串有可能整個不見，所以 `#` 後面寫的參數也一起支援，
 * 讓分享連結有第二種寫法可以試。
 */
function shareSearch() {
  if (window.location.search) return window.location.search
  const hash = window.location.hash.replace(/^#/, '')
  return hash.includes('=') ? `?${hash}` : ''
}

/**
 * 套用分享連結裡的參數（新增缺少的人物、設定預設幣別）。
 * 已經有的人（含別名比對）直接沿用，不會重複建立。
 * 同一組名單預設只套用一次：之後使用者就算把人物刪掉，重新整理也不會自動加回來
 * （force = true 是使用者自己按「套用」時用的，那時就以他的意思為準）。
 */
function applyShareParams(search = shareSearch(), force = false) {
  const { names, currency, notes } = parseShareParams(search)
  if (!names.length && !currency && !notes.length) {
    return { added: [], currencySet: '', notesAdded: [], skipped: true }
  }

  /* 這組名單之前套用過就不再動作，才不會把使用者刪掉的人物加回來 */
  const key = shareLinkKey(names)
  if (key && appliedLinks.includes(key) && !force) {
    return { added: [], currencySet: '', notesAdded: [], skipped: true }
  }

  const added = []
  for (const name of names) {
    const exists = persons.value.some((p) =>
      [p.name, ...(p.aliases ?? [])].some((n) => normalizeName(n) === normalizeName(name)),
    )
    if (exists) continue
    /* 連結不預設誰是「自己」，等使用者上傳或新增記錄時再問 */
    persons.value.push({ id: uid(), name, isSelf: false, aliases: [] })
    added.push(name)
  }

  /* 連結帶進來的備注分類：標成 link，重置時永遠保留 */
  const notesAdded = []
  for (const note of notes) {
    const exists = noteCategories.value.some((c) => noteKey(c.text) === noteKey(note))
    if (exists) continue
    noteCategories.value.push({ text: note, link: true })
    notesAdded.push(note)
  }

  let currencySet = ''
  if (currency && currency !== defaultCurrency.value) {
    defaultCurrency.value = currency
    applyDefaultCurrency()
    currencySet = currency
  }

  const bits = []
  if (added.length) bits.push(`新增人物 ${added.join('、')}`)
  if (notesAdded.length) bits.push(`新增備注分類 ${notesAdded.join('、')}`)
  if (currencySet) bits.push(`預設幣別設為 ${currencySet}`)
  if (bits.length) backupNotice.value = `從連結套用：${bits.join('、')}`

  if (key) {
    /* 只留最近 20 組，免得一直累積 */
    appliedLinks = [...appliedLinks, key].slice(-20)
    put('settings', { id: 'appliedShareLinks', value: appliedLinks }).catch(() => {})
  }
  return { added, currencySet, notesAdded, skipped: false }
}

/* 已經套用過的分享連結名單（存在本機，「重置」時會一起清掉） */
let appliedLinks = []

/* ---------- 備注的分類（常用字串） ---------- */
const noteCategories = ref(seedNoteCategories())

/** 這個備注存成常用分類（已經有就什麼都不做） */
function addNoteCategory(text) {
  const clean = String(text ?? '').trim()
  if (!clean) return false
  if (noteCategories.value.some((c) => noteKey(c.text) === noteKey(clean))) return false
  noteCategories.value.push({ text: clean, link: false })
  return true
}

/** 從記錄卡片按「＋ 常用」 */
function onSaveNoteCategory(text) {
  const clean = String(text ?? '').trim()
  if (!clean) {
    backupNotice.value = '備注是空的，先打點字再存成常用。'
    return
  }
  const added = addNoteCategory(clean)
  backupNotice.value = added ? `已把「${clean}」存成常用的備注分類` : `「${clean}」已經在常用的備注分類裡了`
}

/** 從記錄卡片按「分類」：使用者挑一個填進那一筆的備注 */
async function onPickNoteCategory(record) {
  if (!noteCategories.value.length) {
    await warn('還沒有備注分類', '先在某筆記錄的備注打字，再按「＋ 常用」，分類就會出現在這裡。')
    return
  }
  const chosen = await pickFromList({
    title: '選一個備注分類',
    options: noteCategories.value.map((c) => c.text),
  })
  if (chosen !== null) record.note = chosen
}

/* ---------- 設定頁（整頁切換） ---------- */
const view = ref('main')
const newCategory = ref('')
const storageInfo = ref({ usage: 0, quota: 0, persisted: false })
const offlineReady = ref(false)
const buildTime = typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : ''
const buildTimeText = buildTime
  ? fmtDateTime(new Date(buildTime).getTime())
  : '（開發模式沒有建置時間）'

/*
 * 設定頁＝同一個頁面換一個畫面，所以手機的「返回手勢」（iOS 從左邊緣往右滑）
 * 與 Android 的系統返回鍵原本會直接離開整個 App。
 * 開設定頁時自己補一筆歷史記錄，返回手勢／返回鍵就會回到主畫面。
 */
/*
 * 換頁時的捲動與鎖定：
 *   1. 捲動要在「畫面換完之後」重設。以前是同步呼叫 scrollTo，那時候還是舊畫面，
 *      瀏覽器會用自己的歷史捲動還原蓋回來，遇到新頁面比較短就會停在超出內容的位置
 *      （看起來就是下面一片空白、要滑一下才正常）。
 *   2. 乾脆把瀏覽器的自動還原關掉，捲動完全由我們決定，才不會兩邊搶。
 *   3. 保險：SweetAlert2 開對話框時會把 body 鎖住（inline overflow/padding-right），
 *      要是它沒解掉，整個頁面就不能捲。回到一般頁面時如果沒有任何對話框開著，就清掉。
 */
const resetScroll = () => {
  nextTick(() => {
    window.scrollTo({ top: 0, left: 0 })
    requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0 }))
  })
}

function unlockScrollIfIdle() {
  if (document.querySelector('dialog[open]')) return
  if (document.querySelector('.swal2-container')) return
  if (document.body.style.overflow) document.body.style.overflow = ''
  if (document.body.style.paddingRight) document.body.style.paddingRight = ''
}

const SETTINGS_STATE = 'settings'

const openSettings = async () => {
  if (view.value === 'settings') return
  view.value = 'settings'
  newCategory.value = ''
  unlockScrollIfIdle()
  resetScroll()
  try {
    history.pushState({ [SETTINGS_STATE]: true }, '')
  } catch {
    /* 不能操作歷史記錄（例如無網址的環境）不影響看設定 */
  }
  await Promise.all([loadStorageInfo(), loadOfflineState()])
}

const DECIMEN_STATE = 'decimen'

const openQrPanel = () => {
  if (view.value === 'decimen') return
  view.value = 'decimen'
  unlockScrollIfIdle()
  resetScroll()
  try {
    history.pushState({ [DECIMEN_STATE]: true }, '')
  } catch {
    /* 不能操作歷史記錄不影響使用 */
  }
}

const closeQrPanel = () => {
  const hasQrHistory = !!history.state?.[DECIMEN_STATE]
  cancelQrOperation()
  view.value = 'settings'
  unlockScrollIfIdle()
  resetScroll()
  /* 保留返回鍵的歷史順序；畫面先同步關閉，不等非同步 popstate。 */
  if (hasQrHistory) history.back()
}

/* ---------- 設定頁 ---------- */
/*
 * 設定頁的說明文字平常只顯示一行（超出用 … 收掉），點一下才展開看全部。
 * 群組裡那句「這一組有 X 個欄位…」是動態資訊，不套用這個行為。
 */
function toggleHint(event) {
  const hint = event.target?.closest?.('.view-settings .hint')
  if (!hint || hint.closest('.rule-group')) return
  hint.classList.toggle('open')
}

/** 這台裝置現在是不是已經可以用離線（Service Worker 已經接管） */
async function loadOfflineState() {
  try {
    if (!('serviceWorker' in navigator)) {
      offlineReady.value = false
      return
    }
    if (navigator.serviceWorker.controller) {
      offlineReady.value = true
      return
    }
    const reg = await navigator.serviceWorker.getRegistration()
    offlineReady.value = !!reg?.active
  } catch {
    offlineReady.value = false
  }
}

const closeSettings = () => {
  /* 有自己補的那筆歷史記錄就退回去（讓 popstate 負責切畫面） */
  if (history.state?.[SETTINGS_STATE]) {
    history.back()
    return
  }
  view.value = 'main'
  unlockScrollIfIdle()
  resetScroll()
}

/* 返回手勢／返回鍵：切回上一個頁面就好，不要離開整個 App */
function onPopState() {
  const state = history.state ?? {}
  const want = state[SETTINGS_STATE] ? 'settings' : state[DECIMEN_STATE] ? 'decimen' : 'main'
  if (view.value === want) return
  view.value = want
  if (want !== 'decimen') unlockScrollIfIdle()
  resetScroll()
  if (want === 'settings') Promise.all([loadStorageInfo(), loadOfflineState()])
}

async function loadStorageInfo() {
  try {
    const estimate = await navigator.storage?.estimate?.()
    storageInfo.value = {
      usage: estimate?.usage ?? 0,
      quota: estimate?.quota ?? 0,
      persisted: (await navigator.storage?.persisted?.()) ?? false,
    }
  } catch {
    /* 拿不到就顯示 0，不影響使用 */
  }
}

const mb = (bytes) => (bytes ? `${(bytes / 1048576).toFixed(1)} MB` : '0 MB')

/*
 * 只有 ?admin=1（或 #admin=1）才會顯示「瀏覽器已用空間」那一行。
 * 那是瀏覽器回報的整體用量，包含 OCR 引擎、語言包與離線快取那些系統檔案，
 * 對一般使用者沒有意義（他要看的是自己的資料有多大）。
 */
const isAdmin = (() => {
  try {
    const search = new URLSearchParams(location.search)
    const hash = new URLSearchParams(String(location.hash).replace(/^#/, ''))
    const flag = search.get('admin') ?? hash.get('admin') ?? ''
    return flag === '1' || flag === 'true'
  } catch {
    return false
  }
})()

/*
 * 自己的資料有多大：只算使用者真的放進來的東西——
 * 每一筆記錄的圖片（主圖＋附加圖片）與文字欄位的概略大小，
 * 不含 OCR 語言包、decimen 光學傳輸的程式與其他系統檔案。
 */
const ownUsage = computed(() => {
  let images = 0
  let notes = 0
  for (const r of records.value) {
    images += r.file?.size ?? 0
    for (const img of r.extraImages ?? []) images += img.file?.size ?? 0
    /* 文字欄位很小，但加起來也是資料，粗略用字數估（UTF-16 約 2 bytes/字） */
    notes +=
      (String(r.fileName ?? '').length +
        String(r.note ?? '').length +
        String(r.paidAtText ?? '').length +
        String(r.amount ?? '').length) *
      2
  }
  for (const p of persons.value) notes += String(p.name ?? '').length * 2
  return {
    images,
    records: records.value.length,
    persons: persons.value.length,
    notes,
    total: images + notes,
  }
})

function addCategoryFromInput() {
  const text = newCategory.value.trim()
  if (!text) return
  const added = addNoteCategory(text)
  newCategory.value = ''
  backupNotice.value = added ? `已新增分類「${text}」` : `「${text}」已經在分類清單裡了`
}

async function renameCategory(text) {
  const next = await askText({
    title: '重新命名分類',
    text: '只會改清單裡的名字，已經填在記錄備注上的文字不會跟著改。',
    value: text,
    placeholder: '分類名稱',
  })
  if (next === null) return
  const result = renameNoteCategory(noteCategories.value, text, next)
  if (result === null) {
    await warn('改不了', '名稱不能空白，也不能跟其他分類重複。')
    return
  }
  noteCategories.value = result
}

async function deleteCategory(text) {
  const ok = await askConfirm({
    title: `刪除分類「${text}」？`,
    text: '只會從常用清單移除；已經填在記錄備注上的文字不會被改掉。',
    confirmText: '刪除',
    icon: 'warning',
  })
  if (!ok) return
  noteCategories.value = removeNoteCategory(noteCategories.value, text)
}

const moveCategory = (index, delta) => {
  noteCategories.value = moveNoteCategory(noteCategories.value, index, delta)
}

/* ---------- 記錄的選取（點一下外框亮起來）與「幾分鐘前」 ---------- */
const selectedId = ref('')

const selectRecord = (record) => {
  selectedId.value = record?.id ?? ''
}

/*
 * 點畫面空白的地方就取消選取。對話框（看圖、SweetAlert2）裡面的點擊不算，
 * 所以看完圖關掉之後，原本亮起來的那一筆還是亮的。
 */
function onPageClick(event) {
  const target = event.target
  if (target?.closest?.('.rec, .plain-table tbody tr, dialog, .swal2-container')) return
  selectedId.value = ''
}

/* 每半分鐘更新一次，卡片上的「剛剛／幾分鐘前」才會自己往前走 */
const nowMs = ref(Date.now())
const nowTimer = setInterval(() => (nowMs.value = Date.now()), 30000)

/* ---------- 普通文字模式（只影響「付款記錄」那一區） ---------- */
const plainMode = ref(false)
const plainRows = computed(() => recordCells(records.value, persons.value))

function togglePlainMode() {
  plainMode.value = !plainMode.value
  backupNotice.value = plainMode.value
    ? '已切換成普通文字模式，按「返回」就會看到（點欄位可以直接改）'
    : '已切換回正常模式，按「返回」就會看到'
}

/* ---------- 美麗卡片模式（只影響「付款記錄」那一區的顯示外觀） ----------
   開啟時所有記錄改成 ShowcaseCard；按某一張的「編輯」時，只有那一張切回 RecordCard。
   關閉時清掉單卡編輯狀態，所有資料與沒更改前完全一樣。 */
const cardMode = ref(false)
const editingCardId = ref('')

function toggleCardMode() {
  cardMode.value = !cardMode.value
  editingCardId.value = ''
  backupNotice.value = cardMode.value
    ? '已開啟美麗卡片模式，按「返回」就會看到（按卡片上的「編輯」可單筆修改）'
    : '已關閉美麗卡片模式，所有內容維持不變'
}

function startEditCard(record) {
  editingCardId.value = record?.id ?? ''
  selectRecord(record)
}

function finishEditCard() {
  editingCardId.value = ''
}

/* ---------- 顏色：鎖定框線、選取外框與「還沒填完」的顏色可以自己選 ---------- */
const COLOR_PRESETS = [
  { hex: '#e07297', name: '玫瑰粉' },
  { hex: '#2f6f4e', name: '森林綠' },
  { hex: '#2f6fb0', name: '海藍' },
  { hex: '#7a52c7', name: '紫' },
  { hex: '#f2e600', name: '螢光黃' },
  { hex: '#a5342c', name: '磚紅' },
  { hex: '#4a4f46', name: '墨灰' },
]
const DEFAULT_LOCK_COLOR = '#e07297'
const DEFAULT_PICK_COLOR = '#2f6f4e'
const DEFAULT_NEED_COLOR = '#f2e600'

const lockColor = ref(DEFAULT_LOCK_COLOR)
const pickColor = ref(DEFAULT_PICK_COLOR)
const needColor = ref(DEFAULT_NEED_COLOR)
/* 新標記預設外觀（設定頁「看圖標記預設」）：透明化＋底色＋文字顏色 */
const markDefaultOpacity = ref(DEFAULT_NEW_MARK_OPACITY)
const markDefaultColor = ref(DEFAULT_NEW_MARK_COLOR)
const markDefaultTextColor = ref(DEFAULT_NEW_MARK_TEXT_COLOR)
/* 設定頁的預設顏色列現在改「標記底色」還是「文字顏色」 */
const defaultColorTarget = ref('mark')
/* 輸入框裡的字（按 Enter 或離開欄位才套用，打錯就還原） */
const lockDraft = ref(DEFAULT_LOCK_COLOR)
const pickDraft = ref(DEFAULT_PICK_COLOR)
const needDraft = ref(DEFAULT_NEED_COLOR)
const badColor = ref('')
/* 設定頁的選盤一次只改一個項目（三個功能共用同一組 7 個色球與色碼框） */
const colorTab = ref('lock')

/** 三組顏色（變數名稱、ref、預設值）集中在這裡，設定頁與套用邏輯都吃這一份 */
const COLOR_SLOTS = [
  {
    key: 'lock',
    label: '鎖定框線',
    hint: '鎖定那一筆時的外框與「已鎖定」標記',
    color: lockColor,
    draft: lockDraft,
    preset: DEFAULT_LOCK_COLOR,
    /* 主色、深色版（混黑 22%）、淡色版（混白 88%）；沒有用到的那個就留空 */
    base: '--lock',
    dark: { name: '--lock-dark', target: '#000000', ratio: 0.22 },
    soft: { name: '--lock-soft', target: '#ffffff', ratio: 0.88 },
  },
  {
    key: 'pick',
    label: '選取外框',
    hint: '點到某一筆時亮起來的外框（含淡色光暈）',
    color: pickColor,
    draft: pickDraft,
    preset: DEFAULT_PICK_COLOR,
    base: '--pick',
    dark: null,
    soft: { name: '--pick-soft', target: '#ffffff', ratio: 0.88 },
  },
  {
    key: 'need',
    label: '還沒填完',
    hint: '依「匯出前先檢查」的規則，欄位有缺的記錄會用這個顏色（只標缺的那幾個欄位）',
    color: needColor,
    draft: needDraft,
    preset: DEFAULT_NEED_COLOR,
    base: '--need',
    dark: { name: '--need-dark', target: '#000000', ratio: 0.3 },
    soft: { name: '--need-soft', target: '#ffffff', ratio: 0.86 },
  },
]

/** 目前選盤在改哪一組顏色 */
const activeSlot = computed(() => COLOR_SLOTS.find((s) => s.key === colorTab.value) ?? COLOR_SLOTS[0])

/** `#rgb`／`#rrggbb`（# 可以省略）才收，其他一律當成沒填 */
function normalizeHex(value) {
  const text = String(value ?? '').trim()
  if (!/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) return ''
  const hex = text.replace('#', '').toLowerCase()
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`
}

/** 把顏色往白色（淡）或黑色（深）混，用來做 soft／dark 兩個附屬色 */
function mixHex(hex, target, ratio) {
  const from = parseInt(hex.slice(1), 16)
  const to = parseInt(target.slice(1), 16)
  const part = (shift) => {
    const a = (from >> shift) & 255
    const b = (to >> shift) & 255
    return Math.round(a * (1 - ratio) + b * ratio)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${part(16)}${part(8)}${part(0)}`
}

/*
 * 直接改 :root 上的 CSS 變數，卡片（RecordCard.vue）、表格與對話框都吃得到。
 * 選回預設色時把變數移除，讓 style.css 原本的值生效（外觀跟以前完全一樣）。
 */
function applyColors() {
  const root = document.documentElement
  const set = (name, value) => (value ? root.style.setProperty(name, value) : root.style.removeProperty(name))
  for (const slot of COLOR_SLOTS) {
    const hex = slot.color.value
    const isDefault = hex === slot.preset
    set(slot.base, isDefault ? '' : hex)
    if (slot.dark) set(slot.dark.name, isDefault ? '' : mixHex(hex, slot.dark.target, slot.dark.ratio))
    if (slot.soft) set(slot.soft.name, isDefault ? '' : mixHex(hex, slot.soft.target, slot.soft.ratio))
  }
}

watch(
  COLOR_SLOTS.map((s) => s.color),
  () => {
    for (const slot of COLOR_SLOTS) slot.draft.value = slot.color.value
    applyColors()
  },
  { immediate: true },
)

/** 輸入框套用：合法就直接用，不合法就提示並還原成目前用的顏色 */
function applyColorDraft() {
  const slot = activeSlot.value
  const hex = normalizeHex(slot.draft.value)
  if (!hex) {
    badColor.value = slot.key
    slot.draft.value = slot.color.value
    return
  }
  badColor.value = ''
  slot.color.value = hex
}

/** 選盤上點色球：套用到目前選的那一組 */
function pickColorFor(hex) {
  activeSlot.value.color.value = hex
  badColor.value = ''
}

/**
 * 普通文字模式：點表格裡的欄位就直接改那一筆（沒有其他按鈕）。
 * 付錢人＝單選、受益人＝多選、金額／備注／付款時間＝輸入。
 */
async function editPlainCell(record, key) {
  if (!record) return
  /* 鎖定的記錄不能改：先問要不要解除，解除後接著做原本要做的動作 */
  if (record.locked && !(await unlockToEdit(record))) return

  if (key === 'payer') {
    const chosen = await pickFromList({
      title: '付錢人',
      options: persons.value.map((p) => p.name),
      confirmText: '清除',
    })
    if (chosen === null) return
    const hit = persons.value.find((p) => p.name === chosen)
    record.payerId = hit ? hit.id : ''
    return
  }

  if (key === 'beneficiaries') {
    if (!persons.value.length) {
      await warn('還沒有人物', '先到上面的「人物」新增人物，才能選受益人。')
      return
    }
    const picked = await askChecklist({
      title: '受益人（可多選）',
      confirmText: '套用',
      icon: 'question',
      selectAll: true,
      options: persons.value.map((p) => ({
        key: p.id,
        label: p.name,
        checked: (record.beneficiaryIds ?? []).includes(p.id),
      })),
    })
    if (!picked) return
    record.beneficiaryIds = persons.value.filter((p) => picked[p.id]).map((p) => p.id)
    if (record.splits?.length) record.splits = pruneSplits(record.splits, record.beneficiaryIds)
    if (record.splitDraft?.length) {
      const allowed = new Set(record.beneficiaryIds)
      record.splitDraft = record.splitDraft.map((row) => ({
        ...row,
        beneficiaryIds: (row.beneficiaryIds ?? []).filter((id) => allowed.has(id)),
      }))
    }
    return
  }

  if (key === 'amount') {
    const next = await askText({
      title: '金額',
      text: '只收數字（需要小數點也可以打）。',
      value: record.amount ?? '',
      placeholder: '0.00',
    })
    if (next === null) return
    record.amount = toAmountText(next)
    return
  }

  if (key === 'note') {
    const next = await askTextWithList({
      title: '備注',
      value: record.note ?? '',
      placeholder: '例如：停車費(15:14)',
      options: noteCategories.value.map((c) => c.text),
    })
    if (next === null) return
    record.note = next.trim()
    return
  }

  if (key === 'time') {
    const next = await askText({
      title: '付款時間',
      text: '格式：YYYY-MM-DD HH:mm（可以留空）',
      value: record.paidAtText ?? '',
      placeholder: '2026-08-02 15:23',
    })
    if (next === null) return
    record.paidAtText = next.trim()
    record.paidAtManual = true
  }
}

/* ---------- 匯出前檢查必填欄位 ---------- */
/*
 * 匯出（JSON 備份與設定頁的 .txt）之前先看每一筆有沒有填完：
 * 付錢人、受益人、錢是必填，付款時間與備注則二選一。
 * 「複製文字」不檢查（只是複製到剪貼簿，不算正式匯出）。
 * 不想每次檢查的人可以在設定頁把「匯出前先檢查」關掉。
 */
const checkBeforeExport = ref(true)

/* 要檢查哪些欄位（使用者可以在設定頁改） */
const exportRules = ref(normalizeRules(null))

/** 目前規則的一句話說明 */
const exportRuleSummary = computed(() => describeRules(exportRules.value))

/** 有勾選的欄位（N選M 群組只挑得到這些） */
const exportCheckedFields = computed(() =>
  EXPORT_FIELDS.filter((f) => exportRules.value.checked.includes(f.key)),
)

/** 這個欄位被哪些群組用到（被用到就由群組決定要填幾個，不再個別要求） */
const groupsUsingField = (key) =>
  exportRules.value.groups.filter((g) => g.fields.includes(key)).length

const isFieldChecked = (key) => exportRules.value.checked.includes(key)

/** 勾選／取消一個欄位；取消時要把它從所有 N選M 群組移除 */
function toggleFieldChecked(key, on) {
  if (on) {
    if (!exportRules.value.checked.includes(key)) exportRules.value.checked.push(key)
    return
  }
  exportRules.value.checked = exportRules.value.checked.filter((k) => k !== key)
  exportRules.value.groups = exportRules.value.groups
    .map((g) => ({ ...g, fields: g.fields.filter((f) => f !== key) }))
    .filter((g) => g.fields.length > 0)
}

/** 增加一個 N選M 群組（可以加很多個） */
function addRuleGroup() {
  exportRules.value.groups.push({ id: uid(), fields: [], min: 1 })
}

function removeRuleGroup(group) {
  exportRules.value.groups = exportRules.value.groups.filter((g) => g.id !== group.id)
}

function toggleGroupField(group, key, on) {
  const target = exportRules.value.groups.find((g) => g.id === group.id)
  if (!target) return
  if (on && !target.fields.includes(key)) target.fields.push(key)
  if (!on) target.fields = target.fields.filter((k) => k !== key)
  /* 欄位變少時，最少要填的數量不能超過欄位數 */
  target.min = Math.min(Math.max(1, target.min), Math.max(1, target.fields.length))
}

function setGroupMin(group, value) {
  const target = exportRules.value.groups.find((g) => g.id === group.id)
  if (!target) return
  const max = Math.max(1, target.fields.length)
  target.min = Math.min(Math.max(1, Number(value) || 1), max)
}

/** 有幾筆會被檢查（沒被設成「不用檢查」的） */
const exportCheckedCount = computed(() => records.value.filter((r) => r.checkExport !== false).length)

/** 單筆要不要檢查 */
function setExportCheck(record, checked) {
  record.checkExport = checked
}

const setAllExportCheck = (checked) => {
  records.value.forEach((r) => (r.checkExport = checked))
}

/** DEFAULT：回到原本的規則（付錢人／受益人／錢必填，付款時間與備注二選一），並把所有記錄都設回要檢查 */
async function resetExportRules() {
  exportRules.value = normalizeRules(null)
  records.value.forEach((r) => (r.checkExport = true))
  backupNotice.value = '匯出前檢查已回到預設：付錢人、受益人、錢必填，付款時間與備注二選一'
}

/** 匯出前的必填檢查：回傳還沒填完的記錄（沒開檢查或都填好了就是空陣列） */
function incompleteRecords() {
  if (!checkBeforeExport.value) return []
  return findIncomplete(records.value, (r) => seqLabels.value.get(r.id) ?? r.fileName, exportRules.value)
}

async function warnIncomplete(bad) {
  await warn(
    `有 ${bad.length} 筆還沒填完`,
    `下面這些記錄少了要檢查的欄位（目前規則是「${describeRules(exportRules.value)}」）：\n\n` +
      `${incompleteMessage(bad)}\n\n` +
      '補齊之後再匯出就不會看到這個訊息；也可以到「設定」調整要檢查哪些欄位、或把某幾筆設成不用檢查。',
  )
}

/* ---------- 暫停圖片 OCR ---------- */
/* 勾選後上傳的圖片完全不辨識，直接標成「已跳過辨識」（要跑再自己按重新辨識） */
const pauseOcr = ref(false)

/* ---------- 付款時間的「現在」按鈕 ---------- */
/* 已經做成日曆面板裡的一顆固定按鈕（見 RecordCard 的 addNowButton），不用設定 */

/** 勾選「暫停圖片 OCR」時，把還在排隊的圖片一起停下來 */
function onPauseOcrChange() {
  if (pauseOcr.value) skipPendingOcr()
}

/** 通過回傳 true；有缺就跳出清單並回傳 false */
async function exportAllowed() {
  const bad = incompleteRecords()
  if (!bad.length) return true
  await warnIncomplete(bad)
  return false
}

/*
 * 還沒填完的記錄：卡片外框＋缺的那幾個欄位會變色（顏色可在「設定 → 顏色」改）。
 * 判斷規則跟匯出前的檢查完全同一套，也尊重「這幾筆不用檢查」的設定。
 * 關掉「匯出前先檢查」時就不標（不然兩邊說法會不一致）。
 */
const needFields = computed(() => {
  const map = new Map()
  if (!checkBeforeExport.value) return map
  for (const r of records.value) {
    if (r.checkExport === false) continue
    const missing = missingFieldKeys(r, exportRules.value)
    if (missing.length) map.set(r.id, missing)
  }
  return map
})

/* 有沒有任何一筆沒填完（給卡片判斷要不要標外框） */
const needIds = computed(() => new Set(needFields.value.keys()))

/* ---------- 匯出文字（只文字、不含圖片） ---------- */
const recordsText = () => recordsToText(records.value, persons.value)

function textFileName(ext = 'txt') {
  return ['付款記錄', safeFileNamePart(selfPerson.value?.name), stamp(), '文字']
    .filter(Boolean)
    .join('-')
    .concat(`.${ext}`)
}

async function exportTextOnly() {
  if (!records.value.length) {
    warn('還沒有記錄', '目前沒有任何付款記錄可以匯出。')
    return
  }
  if (!(await exportAllowed())) return
  const fileName = textFileName()
  const file = new File([recordsText()], fileName, { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  backupNotice.value = `已匯出 ${records.value.length} 筆的文字（不含圖片）→ ${fileName}`
}

async function copyTextOnly() {
  if (!records.value.length) {
    warn('還沒有記錄', '目前沒有任何付款記錄可以複製。')
    return
  }
  const text = recordsText()

  /* 先試剪貼簿 API（https 或加到主畫面的 App 才有），失敗再退回舊寫法 */
  try {
    await navigator.clipboard.writeText(text)
    backupNotice.value = `已複製 ${records.value.length} 筆的文字，可以直接貼到 Excel 或記事本`
    return
  } catch {
    /* 繼續往下試 */
  }

  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    if (ok) {
      backupNotice.value = `已複製 ${records.value.length} 筆的文字`
      return
    }
  } catch {
    /* 繼續往下 */
  }

  /* 都不行就把文字顯示出來讓使用者自己長按複製 */
  await Swal.fire({
    title: '複製這段文字',
    html: `<textarea class="copy-area" readonly>${text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')}</textarea>`,
    confirmButtonText: '關閉',
    customClass: { popup: 'copy-popup' },
  })
}

const actionNotice = ref('')

/* 每筆記錄左邊的「來源-序號」，序號依來源各自從 1 開始 */
const sourceOf = (record) => record.source || DEFAULT_SOURCE
const seqLabels = computed(() => labelBySource(records.value, DEFAULT_SOURCE))

/** 重新命名來源：同一個來源的記錄會一起改，改成既有名稱就等於合併 */
/** 重新命名來源：同一個來源的記錄會一起改，改成既有名稱就等於合併 */
async function renameSource(current) {
  const same = records.value.filter((r) => sourceOf(r) === current)
  const target = same.filter((r) => !r.locked)
  if (!target.length) {
    warn('這個來源的記錄都鎖定了', '要改來源名稱，請先解除鎖定。')
    return
  }
  const next = await askText({
    title: '重新命名來源',
    text: `「${current}」的 ${target.length} 筆記錄會一起改。改成已經存在的來源名稱，就等於把兩批合併編號。`,
    value: current,
    placeholder: '來源名稱',
  })
  if (next === null) return
  const name = next.trim().replace(/\s+/g, ' ').slice(0, 40)
  if (!name || name === current) return
  target.forEach((r) => {
    r.source = name
  })
  const lockedCount = same.length - target.length
  backupNotice.value =
    `已把來源「${current}」改名為「${name}」` +
    (lockedCount ? `（有 ${lockedCount} 筆已鎖定，維持原本的來源名稱）` : '')
}

/** 序號上的重新命名：鎖定的要先解除才能改（正常模式與純文字模式都走這裡） */
async function renameSourceFrom(record) {
  if (record?.locked && !(await unlockToEdit(record))) return
  await renameSource(record?.source || DEFAULT_SOURCE)
}

/**
 * 這個瀏覽器解不開的圖先擋下來，不要建出縮圖破圖、也辨識不了的記錄。
 * 最常見的來源是 iPhone 相機的 HEIC——只有 Safari 17+ 能解。
 */
async function canDecode(file) {
  if (typeof createImageBitmap !== 'function') return true
  try {
    const bitmap = await createImageBitmap(file)
    bitmap.close?.()
    return true
  } catch {
    return false
  }
}

/** 所有圖片來源（選檔、貼上）都走這裡 */
async function addFiles(files) {
  const incoming = (files ?? []).filter(Boolean)
  if (!incoming.length) return 0

  /*
   * iOS 貼上圖片時，Blob 的 type 可能是 **UTI**（public.jpeg）或空的，
   * 用 type.startsWith('image/') 過濾會把圖整批丟掉（而且無聲）。
   * 所以型別不對的就看檔頭再判斷，並把真的不是圖的記錄下來。
   */
  const images = []
  const notImage = []
  for (const file of incoming) {
    if (file.type?.startsWith('image/')) {
      images.push(file)
      continue
    }
    try {
      const head = new Uint8Array(await file.slice(0, 32).arrayBuffer())
      const type = sniffImageType(head, file.type)
      if (type.startsWith('image/')) images.push(new File([file], file.name, { type }))
      else notImage.push(`${file.name || '(無名)'}（${file.type || '無型別'}）`)
    } catch {
      notImage.push(`${file.name || '(無名)'}（讀不到檔頭）`)
    }
  }
  if (!images.length) {
    actionNotice.value = notImage.length
      ? `略過 ${notImage.length} 個不是圖片的檔案：${notImage.join('、')}`
      : ''
    return 0
  }

  /* iPhone 相機的 HEIC 先轉成 JPEG，之後在電腦上也看得到 */
  let converted = 0
  const prepared = await Promise.all(
    images.map(async (file) => {
      if (!(await isHeic(file))) return file
      try {
        const jpeg = await heicToJpeg(file)
        converted++
        return jpeg
      } catch {
        /* 這個瀏覽器解不開 HEIC，原檔留著讓下面判斷並提示 */
        return file
      }
    }),
  )

  const checked = await Promise.all(
    prepared.map(async (file) => ({ file, ok: await canDecode(file) })),
  )
  const broken = checked.filter((c) => !c.ok).map((c) => c.file.name)
  const usable = checked.filter((c) => c.ok).map((c) => c.file)

  const notices = []
  if (converted) notices.push(`已把 ${converted} 張 HEIC 照片轉成 JPEG`)
  if (notImage.length) notices.push(`略過 ${notImage.length} 個不是圖片的檔案：${notImage.join('、')}`)
  if (broken.length) {
    notices.push(
      `略過 ${broken.length} 張這個瀏覽器讀不到的圖片：${broken.join('、')}。` +
        'iPhone 相機的 HEIC 照片在電腦版瀏覽器無法顯示，請改用截圖，或在 iPhone 上上傳（iPhone 會自動轉檔）。',
    )
  }

  const picked = await Promise.all(
    usable.map(async (file) => ({
      file,
      time: await readImageTime(file),
      hash: await hashFile(file),
    })),
  )
  /* 依圖片本身的時間排序後，接在最後一筆之後新增 */
  picked.sort((a, b) => a.time.ms - b.time.ms)

  /* MD5 完全相同就是同一張圖（主要圖片或附加圖片都算），不新增記錄 */
  const known = new Set(records.value.flatMap((r) => imageHashes(r)))
  const skipped = []
  let added = 0
  for (const { file, time, hash } of picked) {
    if (known.has(hash)) {
      skipped.push(file.name)
      continue
    }
    known.add(hash)
    records.value.push(newRecord(file, time, hash))
    added++
  }
  if (skipped.length) notices.push(`略過 ${skipped.length} 張重複圖片：${skipped.join('、')}`)

  actionNotice.value = notices.join('\n')
  runOcr()
  /* 回報新增幾筆，呼叫端才知道有沒有成功 */
  return added
}

function onPickImages(event) {
  const files = [...event.target.files]
  event.target.value = ''
  if (!files.length) return
  /* 包 try/catch：addFiles 若丟錯，先前會無聲無息（畫面像卡住） */
  requireSelf(async () => {
    try {
      await addFiles(files)
    } catch (e) {
      actionNotice.value = `上傳圖片失敗：${e?.message ?? e}`
    }
  })
}

/* ---------- 貼上診斷（網址加 ?paste=1）：用來查 WeChat 複製的圖片格式 ---------- */
const pasteDiagOn = new URLSearchParams(window.location.search).get('paste') === '1'
const diagBoxEl = ref(null)
const pasteDiag = ref({ api: '', event: '', dom: '', grab: '', result: '' })
/*
 * 貼上失敗時的技術細節：平常不顯示，一失敗就出現在對話框與卡片上，
 * 讓使用者可以直接回報「到底是哪一種型別拿不到」。
 */
const pasteFailDetail = ref('')

async function readClipboardDiag() {
  const out = []
  out.push(`網址：${location.origin}／安全來源（https 或 localhost）：${window.isSecureContext ? '是' : '否'}`)
  try {
    if (typeof navigator.clipboard?.read !== 'function') {
      out.push('navigator.clipboard.read：不存在')
    } else {
      const items = await navigator.clipboard.read()
      out.push(`items = ${items.length}`)
      for (const [i, item] of items.entries()) {
        out.push(`#${i} types = [${item.types.join('、')}]`)
        for (const type of item.types) {
          try {
            const blob = await item.getType(type)
            out.push(`　${type} → ${blob.size} bytes${type.startsWith('image/') ? '（圖片）' : ''}`)
          } catch (e) {
            out.push(`　${type} → 讀不到（${e?.name ?? e}）`)
          }
        }
      }
    }
  } catch (e) {
    out.push(`錯誤：${e?.name ?? ''} ${e?.message ?? e}`)
  }
  pasteDiag.value.api = out.join('\n')
}

function onDiagPaste(event) {
  const dt = event.clipboardData
  const lines = []
  if (!dt) {
    lines.push('clipboardData = null')
  } else {
    lines.push(`types = [${[...dt.types].join('、')}]`)
    lines.push(`items = [${[...dt.items].map((i) => `${i.kind}:${i.type}`).join('、')}]`)
    lines.push(
      `files = [${[...dt.files]
        .map((f) => `${f.name || '(無名)'}｜${f.type || '(無型別)'}｜${f.size}B`)
        .join('、')}]`,
    )
    for (const type of ['text/plain', 'text/html', 'text/uri-list']) {
      const value = dt.getData?.(type)
      if (value) lines.push(`${type} = ${value.slice(0, 150)}`)
    }
  }
  pasteDiag.value.event = lines.join('\n')
  const before = records.value.length
  /* Safari 是把圖插進 DOM，而且圖會比文字晚到，所以要等它穩定下來 */
  waitForPastedImages(diagBoxEl.value).then(async () => {
    const box = diagBoxEl.value
    if (!box) return
    const imgs = [...box.querySelectorAll('img')].map(
      (img) => (img.getAttribute('src') ?? '').slice(0, 60),
    )
    pasteDiag.value.dom = `DOM：${box.childNodes.length} 個節點、${imgs.length} 張圖${
      imgs.length ? `\nsrc：${imgs.join('\n')}` : ''
    }`

    /* 測試頁：逐張記錄「fetch / canvas / 解碼」過程，並真的把圖加進記錄 */
    const log = []
    const files = await extractPastedFiles(box, '貼上', log)
    pasteDiag.value.grab = log.join('\n')
    if (!files.length) {
      pasteDiag.value.result = `沒有抓到可用的圖（記錄仍為 ${records.value.length} 筆）`
      return
    }
    try {
      const added = await addFiles(files)
      pasteDiag.value.result = `addFiles：新增 ${added} 筆\n記錄：貼上前 ${before} 筆 → 現在 ${records.value.length} 筆`
      if (added > 0) {
        backupNotice.value = `已貼上 ${files.length} 張圖片，新增 ${added} 筆記錄（和「上傳圖片」一樣，會自動辨識金額與時間）`
      }
    } catch (e) {
      pasteDiag.value.result = `addFiles 失敗：${e?.message ?? e}`
    }
  })
}

/* ---------- 貼上圖片 ---------- */

/*
 * iPhone Safari：用手機開 http://192.168.x.x（不是 https）時沒有剪貼簿 API，
 * 有些 App（例如 WeChat）複製的圖 API 也讀不到。
 * 這兩種情況就彈出一個框，請使用者長按 →「貼上」，
 * 瀏覽器會把圖插進那個框裡，程式再從 DOM 把圖抓回來。
 *
 * 兩個地雷：
 *   1. 不要自動對焦那個框——一對焦 iOS 就跳鍵盤並把整頁放大。
 *   2. 框裡的字級要 ≥16px——iOS 對小於 16px 的輸入框也會自動放大畫面。
 */
const pasteDialogEl = ref(null)
const pasteBoxEl = ref(null)
const pasteHint = ref('')
let pasteTargetRecord = null

/** 把 blob:/data: 的網址抓回來變成檔案（Safari 長按貼上時只會給 DOM 的 <img>） */
async function urlToFile(url, name) {
  const res = await fetch(url)
  const blob = await res.blob()
  const buffer = await blob.arrayBuffer()
  const type = blob.type || 'image/png'
  const ext = (type.split('/')[1] ?? 'png').replace('jpeg', 'jpg')
  return new File([buffer], name || `貼上-${stamp()}.${ext}`, { type })
}

async function filesFromPastedHtml(html) {
  if (!html) return []
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const files = []
  for (const [index, img] of [...doc.querySelectorAll('img')].entries()) {
    const src = img.getAttribute('src') ?? ''
    if (!/^(blob:|data:|https?:)/i.test(src)) continue
    try {
      const file = await urlToFile(src, `貼上-${stamp()}-${index + 1}.png`)
      const head = new Uint8Array(await file.slice(0, 32).arrayBuffer())
      const type = sniffImageType(head, file.type)
      if (type.startsWith('image/')) {
        files.push(new File([file], `貼上-${stamp()}-${index + 1}.${extFromMime(type)}`, { type }))
      }
    } catch {
      /* 不支援的剪貼簿 HTML 圖片改走輸入框 DOM 擷取 */
    }
  }
  return files
}

async function imageFilesFromClipboard(files) {
  const images = []
  for (const file of files) {
    try {
      const head = new Uint8Array(await file.slice(0, 32).arrayBuffer())
      const type = sniffImageType(head, file.type)
      if (type.startsWith('image/')) {
        images.push(
          file.type === type
            ? file
            : new File([file], file.name || `貼上-${stamp()}.${extFromMime(type)}`, { type }),
        )
      }
    } catch {
      /* 忽略非圖片剪貼簿項目 */
    }
  }
  return images
}

/*
 * 從一個剪貼簿項目取出圖片。
 *
 * iOS（Safari 與加到主畫面的 PWA）常常會騙人：ClipboardItem.types 裡明明寫著
 * image/png，實際呼叫 getType('image/png') 卻直接 reject，或回一個 0 byte 的 blob。
 * 以前的寫法是「有 image/* 就呼叫、沒有包 try」，那一 reject 就會讓整個貼上中斷，
 * 使用者只看到「讀到 N 個項目」卻一張都沒進來。
 *
 * 所以這裡每一種型別都各自包起來，一個失敗就換下一種；全部失敗才回空的。
 * 回傳 { files, notes }，notes 是給畫面看的失敗原因（診斷用）。
 */
async function filesFromClipboardItem(item, notes = []) {
  const types = [...(item?.types ?? [])]
  const files = []

  /* 先試圖片型別，但要確認真的拿得到位元組（0 byte 不算） */
  for (const type of types.filter((t) => t.toLowerCase().startsWith('image/'))) {
    try {
      const blob = await item.getType(type)
      if (!blob || !blob.size) {
        notes.push(`${type}：拿到 0 byte`)
        continue
      }
      const head = new Uint8Array(await blob.slice(0, 32).arrayBuffer())
      const mime = sniffImageType(head, blob.type || type)
      if (!mime.startsWith('image/')) {
        notes.push(`${type}：內容不是圖片（${mime || '認不出來'}）`)
        continue
      }
      files.push(new File([blob], `貼上-${stamp()}.${extFromMime(mime)}`, { type: mime }))
      return { files, notes }
    } catch (e) {
      notes.push(`${type}：${e?.name || e?.message || e}`)
    }
  }

  /* 有些來源只給 HTML（例如從網頁複製圖片），裡面可能夾著圖 */
  const htmlType = types.find((type) => type.toLowerCase() === 'text/html')
  if (htmlType) {
    try {
      const html = await (await item.getType(htmlType)).text()
      const fromHtml = await filesFromPastedHtml(html)
      if (fromHtml.length) return { files: fromHtml, notes }
      notes.push('text/html：裡面沒有可用的圖')
    } catch (e) {
      notes.push(`text/html：${e?.name || e?.message || e}`)
    }
  }

  /* 最後把其他型別都拿來 sniff 一次（有些平台給圖但不標 image/*） */
  for (const type of types) {
    const lower = type.toLowerCase()
    if (lower.startsWith('image/') || lower === 'text/html' || lower.startsWith('text/')) continue
    try {
      const blob = await item.getType(type)
      if (!blob?.size) continue
      const head = new Uint8Array(await blob.slice(0, 32).arrayBuffer())
      const mime = sniffImageType(head, blob.type || type)
      if (mime.startsWith('image/')) {
        files.push(new File([blob], `貼上-${stamp()}.${extFromMime(mime)}`, { type: mime }))
        return { files, notes }
      }
    } catch (e) {
      notes.push(`${type}：${e?.name || e?.message || e}`)
    }
  }

  return { files, notes }
}

function closePasteDialog() {
  const box = pasteBoxEl.value
  if (box) box.innerHTML = ''
  pasteTargetRecord = null
  pasteFailDetail.value = ''
  pasteDialogEl.value?.close?.()
}

/*
 * 使用者也可能用 Esc／點背景把貼上框關掉，那條路不會經過 closePasteDialog()。
 * 一定要在 @close 也清掉 pasteTargetRecord——它沒清掉的話，之後按「貼上」會被
 * 當成「要補圖到某一筆記錄」，檔案被丟進看圖頁而不是新增記錄，
 * 使用者看到的就會是「讀到 N 個項目，但沒有匯入任何記錄」。
 */
function onPasteDialogClose() {
  const box = pasteBoxEl.value
  if (box) box.innerHTML = ''
  pasteTargetRecord = null
}

/**
 * 等 Safari 把圖插進框裡。
 * 關鍵：貼上的**文字是立刻到的，圖片常常慢好幾百毫秒才插進來**，
 * 所以不能只看一次（先前只等 80ms，圖還沒到就被判「沒有圖」）。
 */
function waitForPastedImages(box, { timeoutMs = 5000, settleMs = 400 } = {}) {
  return new Promise((resolve) => {
    if (!box) return resolve(0)
    const started = Date.now()
    let lastCount = 0
    let lastChange = Date.now()
    const timer = setInterval(() => {
      const count = box.querySelectorAll('img').length
      if (count !== lastCount) {
        lastCount = count
        lastChange = Date.now()
      }
      const settled = lastCount > 0 && Date.now() - lastChange >= settleMs
      if (settled || Date.now() - started >= timeoutMs) {
        clearInterval(timer)
        resolve(lastCount)
      }
    }, 200)
  })
}

/**
 * 把框裡的圖抓成檔案。
 * 兩條路，逐張試：
 *   1. fetch(blob URL) 後立刻讀成 bytes（最快、不失真）
 *   2. fetch 被擋時（iOS 有時不給）改畫到 canvas 再匯出：
 *      用**同一個 canvas、長邊上限 2000**，畫完立刻釋放，避免記憶體爆掉閃退。
 * log 陣列有給的話，會把每一步寫進去（測試頁用）。
 */
async function extractPastedFiles(box, tag = '貼上', log = null) {
  if (!box) return []
  const files = []
  const canvas = document.createElement('canvas')
  const imgs = [...box.querySelectorAll('img')]
  if (log) log.push(`框裡：${box.childNodes.length} 個節點、${imgs.length} 張圖`)

  for (const [i, img] of imgs.entries()) {
    const src = img.getAttribute('src') ?? ''
    const px = `${img.naturalWidth || img.width || 0}x${img.naturalHeight || img.height || 0}`
    const name = (ext) => `${tag}-${stamp()}-${i + 1}.${ext}`

    if (!/^(blob:|data:)/i.test(src)) {
      if (log) log.push(`#${i + 1} 不是 blob/data（${src.slice(0, 20)}）`)
      continue
    }

    /* 路 1：fetch */
    try {
      const blob = await (await fetch(src)).blob()
      const buffer = await blob.arrayBuffer()
      if (buffer.byteLength) {
        /* iOS 給的可能是 UTI（public.jpeg）→ 用檔頭換成正確 MIME */
        const sniffed = sniffImageType(new Uint8Array(buffer.slice(0, 32)), blob.type)
        const type = sniffed.startsWith('image/') ? sniffed : 'image/jpeg'
        const file = new File([buffer], name(extFromMime(type)), { type })
        files.push(file)
        if (log) {
          log.push(
            `#${i + 1} ${px}｜fetch OK｜${blob.type || '(無型別)'} → ${type}｜${Math.round(
              buffer.byteLength / 1024,
            )}KB｜解碼${(await canDecode(file)) ? 'OK' : '失敗'}`,
          )
        }
        continue
      }
      if (log) log.push(`#${i + 1} ${px}｜fetch 得到 0 bytes，改用 canvas`)
    } catch (e) {
      if (log) log.push(`#${i + 1} ${px}｜fetch 失敗（${e?.name ?? e}），改用 canvas`)
    }

    /* 路 2：canvas（記憶體安全版） */
    try {
      const w = img.naturalWidth || img.width
      const h = img.naturalHeight || img.height
      if (!w || !h) {
        if (log) log.push(`　└ canvas 也不行：圖沒有尺寸`)
        continue
      }
      /* 長邊上限 2800：一般手機截圖（約 1290×2796）不會被縮小，OCR 更準；
         同一個 canvas 逐張重用、畫完立刻釋放，所以記憶體不會累積 */
      const scale = Math.min(1, 2800 / Math.max(w, h))
      const outW = Math.round(w * scale)
      const outH = Math.round(h * scale)
      canvas.width = outW
      canvas.height = outH
      canvas.getContext('2d').drawImage(img, 0, 0, outW, outH)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
      canvas.width = 0
      canvas.height = 0
      if (blob?.size) {
        files.push(new File([blob], name('jpg'), { type: 'image/jpeg' }))
        if (log) log.push(`　└ canvas 救回 ${outW}x${outH}｜jpeg｜${Math.round(blob.size / 1024)}KB`)
      } else if (log) {
        log.push(`　└ canvas 失敗（toBlob 回空）`)
      }
    } catch (e) {
      if (log) log.push(`　└ canvas 失敗（${e?.name ?? e}）`)
    }
  }
  return files
}

/**
 * 等圖插進來、抓成檔案；取不到時保留視窗，讓使用者可以重試。
 */
async function harvestPasteBox(html = '') {
  const box = pasteBoxEl.value
  if (!box) return 0
  const targetRecord = pasteTargetRecord
  let files = await filesFromPastedHtml(html)
  if (!files.length) {
    await waitForPastedImages(box)
    files = await extractPastedFiles(box, '貼上')
  }
  if (!files.length) {
    pasteHint.value =
      '目前沒有抓到圖片，貼上視窗仍保持開啟。請再長按輸入框選「貼上」，或改用上傳圖片。'
    return 0
  }
  try {
    const added = targetRecord ? await addViewerFiles(targetRecord, files) : await addFiles(files)
    closePasteDialog()
    if (added > 0 && !targetRecord) {
      /* 明確告訴使用者：跟一般上傳一樣，已經變成記錄了（辨識中） */
      backupNotice.value = `已貼上 ${files.length} 張圖片，新增 ${added} 筆記錄（和「上傳圖片」一樣，會自動辨識金額與時間）`
    } else if (!targetRecord) {
      backupNotice.value = `抓到了 ${files.length} 張圖，但沒有新增記錄。\n${
        actionNotice.value || '（沒有其他說明）'
      }`
    }
    return added
  } catch (e) {
    pasteHint.value = `貼上圖片失敗：${e?.message ?? e}\n視窗仍保持開啟，可以重試或改用上傳圖片。`
    return 0
  }
}

function addPastedFiles(files, targetRecord) {
  closePasteDialog()
  if (targetRecord) {
    addViewerFiles(targetRecord, files).catch((e) => {
      viewerMsg.value = `貼上圖片失敗：${e?.message ?? e}`
    })
  } else {
    requireSelf(async () => {
      try {
        await addFiles(files)
      } catch (e) {
        actionNotice.value = `貼上圖片失敗：${e?.message ?? e}`
      }
    })
  }
}

function onPasteBox(event) {
  const clipboardData = event.clipboardData
  const files = [...(clipboardData?.files ?? [])]
  for (const item of clipboardData?.items ?? []) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (
      file &&
      !files.some(
        (existing) =>
          existing.name === file.name &&
          existing.size === file.size &&
          existing.type === file.type,
      )
    ) {
      files.push(file)
    }
  }
  const targetRecord = pasteTargetRecord
  const html = clipboardData?.getData?.('text/html') ?? ''
  const typedImages = files.filter((file) => file.type?.startsWith('image/'))
  if (typedImages.length) {
    event.preventDefault()
    addPastedFiles(typedImages, targetRecord)
    return
  }
  if (files.length) {
    imageFilesFromClipboard(files).then((images) => {
      if (images.length) addPastedFiles(images, targetRecord)
      else harvestPasteBox(html)
    })
    return
  }
  /* 剪貼簿沒給圖片檔案：解析 HTML，再等 Safari 把圖插進 DOM */
  harvestPasteBox(html)
}

/**
 * 彈出貼上框：打開後自動對焦貼上框（iOS 才會出現內建「貼上」選單），
 * 但貼上框有 inputmode="none"，所以不會跳鍵盤、也不會把畫面放大。
 */
function openPasteDialog(message, targetRecord = null) {
  pasteHint.value = message
  pasteTargetRecord = targetRecord
  pasteDialogEl.value?.showModal()
  nextTick(() => pasteBoxEl.value?.focus())
}

/*
 * targetRecord 只在「看圖頁要補圖」時才會傳進來（pasteImages(record)）。
 *
 * 主畫面的按鈕是 @click="pasteImages"，Vue 會把 **PointerEvent** 當第一個參數傳進來！
 * 以前沒有擋掉，event 是 truthy，就會被當成「要補圖到某一筆記錄」，
 * 檔案被丟進 addViewerFiles(event, …) 而不是新增記錄 —— 完全沒有訊息，
 * 使用者看到的只有「讀到 N 個項目，但沒有匯入任何記錄」。
 * 所以這裡只接受「看起來像記錄」的東西，其他一律當成沒有指定。
 */
const isRecordLike = (value) =>
  !!value && typeof value === 'object' && typeof value.id === 'string' && 'fileName' in value

async function pasteImages(targetRecord = null) {
  if (!isRecordLike(targetRecord)) targetRecord = null
  if (targetRecord?.locked) return
  if (!targetRecord) actionNotice.value = ''
  /*
   * 主畫面的「貼上」是「新增記錄」，不是「補圖到某一筆」。
   * 這裡明確把殘留的 target 清掉，避免上一次在看圖頁按過補圖之後，
   * 這一下被當成補圖（檔案會進看圖頁而不是變成新記錄）。
   */
  if (!targetRecord) pasteTargetRecord = null
  const paste = async () => {
    if (typeof navigator.clipboard?.read !== 'function') {
      openPasteDialog(
        window.isSecureContext
          ? '這個瀏覽器不能直接讀取剪貼簿。\n請長按下面那格，選「貼上」。'
          : `目前網址是 ${location.origin}，不是 https，瀏覽器不給用剪貼簿。\n請長按下面那格，選「貼上」，一樣可以把圖加進來。`,
        targetRecord,
      )
      return
    }
    let items = []
    const notes = []
    try {
      items = await navigator.clipboard.read()
    } catch (e) {
      openPasteDialog(
        `讀不到剪貼簿（${e?.name || e?.message || e}）。\n請長按下面那格，選「貼上」。`,
        targetRecord,
      )
      return
    }

    const files = []
    for (const item of items) {
      try {
        const one = await filesFromClipboardItem(item, notes)
        files.push(...one.files)
        for (const type of item.types ?? []) notes.push(`・${type}`)
      } catch (e) {
        notes.push(`整項失敗：${e?.name || e?.message || e}`)
      }
    }

    if (!files.length) {
      /*
       * 讀到了項目卻拿不到圖（iOS 最常見）。不要只丟一句錯誤就結束——
       * 把「長按貼上」那條路直接打開，並把技術細節顯示出來方便回報。
       */
      const detail = [`剪貼簿讀到 ${items.length} 個項目，但沒有可用的圖片。`, ...notes].join('\n')
      pasteFailDetail.value = detail
      pasteDiag.value.result = detail
      openPasteDialog(
        `剪貼簿裡有 ${items.length} 個項目，可是直接讀不到圖片（iOS 常見）。\n` +
          '請長按下面那格，選「貼上」，就會把圖加進來。',
        targetRecord,
      )
      return
    }

    if (targetRecord) {
      await addViewerFiles(targetRecord, files)
    } else {
      try {
        await addFiles(files)
      } catch (e) {
        actionNotice.value = `貼上圖片失敗：${e?.message ?? e}`
      }
    }
  }
  if (targetRecord) paste()
  else requireSelf(paste)
}

/* 直接按 Ctrl+V 也能貼上（貼上框自己會處理，不要重複加） */
function onPaste(event) {
  /* 診斷模式不要真的加記錄，才看得清楚剪貼簿裡有什麼 */
  if (pasteDiagOn) return
  if (pasteBoxEl.value?.contains(event.target)) return
  const files = [...(event.clipboardData?.files ?? [])]
  if (!files.some((f) => f.type?.startsWith('image/'))) return
  event.preventDefault()
  requireSelf(() => addFiles(files))
}

/* ---------- 離線 OCR ---------- */
const ocrBusy = ref(false)
const ocrDone = ref(0)
const ocrTotal = ref(0)
const ocrLabel = ref('')
/* 正在辨識的這一張跑到幾 %（進度條要顯示「這一張」的進度，不能只跳張數） */
const ocrFilePercent = ref(0)
const ocrStage = ref('')
const ocrStop = ref(false)
const pendingOcrCount = computed(
  () => records.value.filter((r) => r.ocrStatus === 'pending').length,
)

/*
 * 進度條的位置＝已經辨識完的張數 ＋ 正在跑的這一張的百分比。
 * 這樣一張大圖在辨識時，條子會順順地走，而不是整張跑完才跳一格。
 */
const ocrPercent = computed(() => {
  if (!ocrTotal.value) return 0
  const inside = Math.min(100, Math.max(0, ocrFilePercent.value)) / 100
  return Math.min(100, ((ocrDone.value + inside) / ocrTotal.value) * 100)
})

/** 使用者按「跳過」：這張不再辨識，圖與其他欄位都留著 */
function skipOcr(record) {
  if (!record) return
  if (record.locked) return
  if (record.ocrStatus === 'pending' || record.ocrStatus === 'running') {
    record.ocrStatus = 'skipped'
    record.ocrProgress = 0
  }
}

/** 跳過目前正在辨識的那一張 */
function skipCurrentOcr() {
  skipOcr(records.value.find((r) => r.ocrStatus === 'running'))
}

/** 全部停止：正在跑的結果不要、排隊的留在「等待辨識」 */
function stopOcr() {
  ocrStop.value = true
  records.value.forEach((r) => {
    if (r.ocrStatus === 'running' || r.ocrStatus === 'pending') r.ocrStatus = 'pending'
  })
}

/**
 * 暫停 OCR 時，把所有還在排隊的圖片直接標成「已跳過辨識」。
 * 上傳時就會先擋掉（見 markPendingOcr），這裡是使用者中途勾選時的補救。
 */
function skipPendingOcr() {
  for (const r of records.value) {
    if (r.ocrStatus === 'pending') {
      r.ocrStatus = 'skipped'
      r.ocrProgress = 0
    }
  }
  ocrStop.value = true
}

/**
 * 圖片準備好之後要排辨識：暫停中就直接標成已跳過，
 * 不然就是一般的 pending（使用者之後可以自己按重新辨識）。
 */
function markPendingOcr(record) {
  record.ocrProgress = 0
  record.ocrError = ''
  if (pauseOcr.value) {
    record.ocrStatus = 'skipped'
    return
  }
  record.ocrStatus = 'pending'
}

async function runOcr() {
  if (ocrBusy.value) return
  if (pauseOcr.value) {
    skipPendingOcr()
    return
  }
  ocrBusy.value = true
  ocrStop.value = false
  try {
    /* OCR 途中又上傳新圖時，這裡會再撿起來跑一輪（鎖定的不辨識、也不會被改到） */
    let queue = records.value.filter((r) => r.ocrStatus === 'pending' && !r.locked)
    while (queue.length && !ocrStop.value) {
      ocrDone.value = 0
      ocrTotal.value = queue.length
      for (const rec of queue) {
        if (ocrStop.value) break
        rec.ocrStatus = 'running'
        ocrLabel.value = rec.fileName
        ocrFilePercent.value = 0
        ocrStage.value = ''
        try {
          /* 兩種模式並行跑，進度取兩邊平均 */
          const passProgress = [0, 0]
          const passes = await recognizePasses(rec.file, (m, pass, count) => {
            passProgress[pass] = m.progress ?? 0
            rec.ocrProgress = Math.round(
              (passProgress.reduce((sum, p) => sum + p, 0) / count) * 100,
            )
            ocrFilePercent.value = rec.ocrProgress
            ocrStage.value = m.status ?? ''
          })
          /* 辨識期間使用者按了「跳過」或「全部停止」→ 結果就不要了 */
          if (rec.ocrStatus !== 'running') {
            ocrDone.value++
            continue
          }
          /* 辨識期間被鎖定：結果一樣不要寫進去（要改就得先解鎖重新辨識） */
          if (rec.locked) {
            rec.ocrStatus = 'skipped'
            rec.ocrProgress = 0
            ocrDone.value++
            continue
          }
          rec.ocrText = passes.map((p) => p.text).join('\n----------\n')
          const { dates, amounts } = mergeParsed(
            passes.map((p) => parsePaymentText(p.text, p.heights)),
          )
          rec.amounts = amounts
          const ms = pickDate(dates)
          if (ms && !rec.paidAtManual) rec.paidAtText = fmtDateTime(ms)
          const pick = pickDefaultAmount(amounts, defaultCurrency.value)
          if (pick && !rec.currencyLocked) {
            rec.currency = pick.currency
            rec.amount = String(pick.value)
          }
          rec.ocrStatus = 'done'
          editBase.set(rec.id, editSignature(rec))
        } catch (e) {
          rec.ocrStatus = 'error'
          rec.ocrError = `辨識失敗：${e?.message ?? e}`
          editBase.set(rec.id, editSignature(rec))
        }
        rec.ocrProgress = 100
        ocrDone.value++
      }
      if (ocrStop.value) break
      queue = records.value.filter((r) => r.ocrStatus === 'pending' && !r.locked)
    }
  } finally {
    ocrBusy.value = false
    ocrLabel.value = ''
    ocrFilePercent.value = 0
    ocrStage.value = ''
  }
}

function applyDefaultCurrency() {
  records.value.forEach((r) => {
    if (r.locked || r.currencyLocked || !r.amounts?.length) return
    const hit = r.amounts.find((a) => a.currency === defaultCurrency.value)
    if (hit) {
      r.currency = hit.currency
      r.amount = String(hit.value)
    }
  })
}

/**
 * 手動新增的記錄（沒有圖片）點「無圖」就能補圖片上去，**可以一次選多張**：
 * 依圖片本身的時間排序（跟批次上傳同一個規則），最早的那張當主圖（拿去辨識金額與時間），
 * 其餘的變成這一筆的附加圖片。標題維持使用者原本看到的「手動新增N」。
 */
async function attachImage(record, input) {
  const files = (Array.isArray(input) ? input : [input]).filter(Boolean)
  try {
    /* 鎖定的記錄不能補圖（要換圖請先解除鎖定） */
    if (record.locked) {
      actionNotice.value = `「${record.fileName}」已鎖定，要補圖片請先解除鎖定。`
      return
    }
    if (!files.length) return

    const notices = []
    const ready = []
    for (const file of files) {
      try {
        let picked = file
        if (await isHeic(picked)) {
          try {
            picked = await heicToJpeg(picked)
          } catch {
            /* 這個瀏覽器解不開 HEIC，原檔留著讓下面判斷並提示 */
          }
        }
        if (!(await canDecode(picked))) {
          notices.push(`${file.name}：這個瀏覽器讀不到`)
          continue
        }
        const hash = await hashFile(picked)
        /* 同一張圖已經用過就擋下來（別筆記錄或這筆自己的圖片都算），免得同一筆帳記兩次 */
        const twin = findImageOwner(records.value, hash)
        if (twin) {
          notices.push(
            twin.record.id === record.id
              ? `${file.name}：這筆已經有同一張圖了`
              : `${file.name}：已經用在「${twin.record.fileName}」（${seqLabels.value.get(twin.record.id) ?? ''}）`,
          )
          continue
        }
        const time = await readImageTime(picked)
        ready.push({ picked, hash, time, fileName: file.name })
      } catch (e) {
        notices.push(`${file.name}：${e?.message ?? e}`)
      }
    }

    /* 依圖片本身的時間排序：最早的那張當主圖，其餘照時間排成附加圖片 */
    ready.sort((a, b) => (a.time.ms || 0) - (b.time.ms || 0))
    if (!ready.length) {
      actionNotice.value = notices.join('；') || '這些圖片都無法使用。'
      return
    }

    const [main, ...extra] = ready
    setMainImage(record, main)
    if (extra.length) {
      record.extraImages = [
        ...(record.extraImages ?? []),
        ...extra.map((item) => ({
          id: uid(),
          file: item.picked,
          url: URL.createObjectURL(item.picked),
          fileName: item.fileName,
          hash: item.hash,
          fileTime: item.time.ms,
          fileTimeSource: item.time.source,
          marks: [],
        })),
      ]
    }
    const bits = [`已補上 ${ready.length} 張圖片`]
    if (extra.length) bits.push(`${extra.length} 張放在附加圖片（主圖是時間最早的那張）`)
    if (notices.length) bits.push(notices.join('；'))
    actionNotice.value = bits.join('，')
  } catch (e) {
    actionNotice.value = `加圖片失敗：${e?.message ?? e}`
  }
}

/** 把一張已經驗證好的圖片設成主圖（卡片縮圖）並重新辨識 */
function setMainImage(record, { picked, hash, time }) {
  /*
   * 使用者自己填過的金額與時間不要被辨識結果蓋掉
   * （手動新增時自動帶入的付款時間不算「自己填的」，所以還是讓辨識結果更新它）
   */
  if (record.amount !== '') record.currencyLocked = true

  revoke(record.url)
  record.file = picked
  record.hash = hash
  if (!record.fileTime) {
    record.fileTime = time.ms
    record.fileTimeSource = time.source
  }
  record.url = URL.createObjectURL(picked)
  markPendingOcr(record)
  runOcr()
}

async function removeRecord(record) {
  const ok = await askConfirm({
    title: '確定要刪除這筆記錄嗎？',
    text: record.locked
      ? `${record.fileName || '這筆記錄'} 已鎖定，刪除後圖片與辨識結果都不會留下。`
      : `${record.fileName || '這筆記錄'} 的圖片與辨識結果都會一起刪掉。`,
    confirmText: '刪除',
    icon: 'warning',
  })
  if (!ok) return
  revoke(record.url)
  records.value = records.value.filter((r) => r.id !== record.id)
  /* 刪掉中間的「手動新增」之後，後面的號碼要往前補（順序更新） */
  renumberManualRecords()
}

/* ---------- 更多：改名、鎖定／解除與刪除（刪除鈕從卡片搬到這裡） ---------- */
const moreDialogEl = ref(null)
const moreRecord = ref(null)
/* 改名用的草稿：開對話框時填入現在的名稱 */
const moreName = ref('')

function openMoreRecord(record) {
  moreRecord.value = record
  moreName.value = record?.fileName ?? ''
  nextTick(() => {
    const dialog = moreDialogEl.value
    dialog?.showModal()
    dialog?.focus?.()
  })
}

const closeMoreRecord = () => moreDialogEl.value?.close()

/* 只打名字、沒打副檔名時自動接回原本的副檔名（eat → eat.png） */
const withOriginalExt = (name, original) => {
  const text = String(name ?? '').trim()
  if (!text) return ''
  const dot = String(original ?? '').lastIndexOf('.')
  if (text.includes('.') || dot <= 0) return text
  return `${text}${String(original).slice(dot)}`
}

const canRenameFromMore = computed(() => {
  const record = moreRecord.value
  if (!record || record.locked) return false
  const next = withOriginalExt(moreName.value, record.fileName)
  return !!next && next !== record.fileName
})

/** 從「更多」改記錄名稱（卡片上的名稱只是顯示） */
function renameFromMore() {
  const record = moreRecord.value
  if (!record || !canRenameFromMore.value) return
  record.fileName = withOriginalExt(moreName.value, record.fileName)
  moreName.value = record.fileName
  actionNotice.value = `已改名為「${record.fileName}」`
}

/**
 * 鎖定／解除。
 * 鎖定過的記錄，之後就算解除，「這張圖有多個金額，用哪一個？」也不會再出現
 * （amountChooserOff 會一直留著）。
 */
function setLocked(record, locked) {
  if (!record) return
  record.locked = locked
  if (locked) record.amountChooserOff = true
}

/** 從「更多」按鎖定／解除；解除後就停在同一個對話框，可以接著刪除或關閉 */
function toggleLockFromMore() {
  const record = moreRecord.value
  if (!record) return
  setLocked(record, !record.locked)
  actionNotice.value = record.locked
    ? `已鎖定「${record.fileName}」。這筆記錄的欄位、受益人、重新辨識與補圖都停用了，圖片還是可以放大看。`
    : `已解除鎖定「${record.fileName}」。`
}

/** 「更多」裡的刪除：先把對話框關掉，SweetAlert2 才不會被壓在下面 */
async function deleteFromMore() {
  const record = moreRecord.value
  if (!record) return
  closeMoreRecord()
  /* 等對話框真的關好（close 事件是非同步的）再跳確認視窗 */
  await nextTick()
  await removeRecord(record)
}

/**
 * 純文字模式點到已鎖定的那一列：先問要不要解除。
 * 使用者按「解除並修改」就解除鎖定，接著照原本的動作繼續（等於解鎖後直接改）。
 */
async function unlockToEdit(record) {
  const ok = await askConfirm({
    title: '這筆記錄已鎖定',
    text: `${record.fileName} 已經鎖定，要修改就要先解除。`,
    confirmText: '解除並修改',
    icon: 'warning',
  })
  if (!ok) return false
  setLocked(record, false)
  return true
}

/* 辨識失敗或逾時後，讓使用者可以重試 */
function retryOcr(record) {
  if (record.locked) return
  markPendingOcr(record)
  runOcr()
}

/* 元件或非同步流程出錯時，直接在畫面上說出來（不然會像「卡住」，得 F5） */
function onAppError(event) {
  const message = event?.detail?.message ?? '未知錯誤'
  actionNotice.value = `程式發生錯誤（畫面可能沒有更新）：${message}\n如果剛剛上傳／貼上的圖片沒出現，請再試一次；再不行就重新整理。`
}

/* ---------- 看圖（一筆記錄可以有很多張） ---------- */
const viewing = ref(null)
const viewerEl = ref(null)
/* 在看圖頁選「上傳圖片」用的檔案欄位 */
const viewerPickEl = ref(null)
const zoom = ref(1)
/* 現在看的是第幾張（0 = 主要圖片） */
const viewIndex = ref(0)
/* 看圖頁的小訊息（加入幾張、哪張重複了…） */
const viewerMsg = ref('')

const viewingImages = computed(() => recordImages(viewing.value))
const currentImage = computed(() => viewingImages.value[viewIndex.value] ?? viewingImages.value[0] ?? null)

/* ---------- 看圖標記（人物標記／文字標記） ----------
 * 標記存在「那一張圖片」自己的 marks 陣列：主要圖片在 record.marks，
 * 附加圖片在 extraImages[i].marks。位置用圖片相對座標（0～1）、大小用倍率，
 * 所以縮放、關掉再打開、重新整理都不會移位，而且隨時可以再移動／縮放。
 */
const stageEl = ref(null)
const canvasEl = ref(null)
const markInputEl = ref(null)
const markPanelOpen = ref(false)
/* 下拉選單選中的人物：非空＝點圖片就會放這個人物的標記 */
const markPersonId = ref('')
const markText = ref('')
/* 文字輸入模式：平常收起（第一行只顯示人物名字＋T+ 圖示），按 T+ 才展開整行輸入框 */
const markTextMode = ref(false)
const selectedMarkId = ref('')
const draggingMarkId = ref('')
/* 顏色列現在要改的是「標記底色（mark）」還是「文字顏色（text）」 */
const colorTarget = ref('mark')
/* 標記金額輸入：標記模式下永遠顯示在調色盤下方；點人物標記即可輸入金額／備註，
   與分配金額頁雙向同步。以每一個標記的 id 為鍵，同一個名字重複標記也能各有金額／備註。 */
const billEntries = ref({})
const activeBillMarkId = ref('')

/* 目前這張圖片真正的 marks 陣列（直接指向記錄裡的資料，改了就會存回本機） */
const currentMarks = computed(() => {
  const record = viewing.value
  const image = currentImage.value
  if (!record || !image) return []
  if (image.isMain) return record.marks ?? []
  return (record.extraImages ?? []).find((img) => img.id === image.id)?.marks ?? []
})

/* 整筆記錄（所有圖片）上每一個人物標記都算一筆（同一個人可重複標記，不合併）。
   重複名字時在下拉加上 #1／#2 方便分辨。 */
const markBillMarks = computed(() => {
  const marks = []
  for (const image of recordImages(viewing.value)) {
    for (const mark of image.marks ?? []) {
      if (mark.kind !== PERSON_MARK || !mark.personId) continue
      marks.push({ key: String(mark.id), personId: mark.personId, name: markLabel(mark, persons.value) })
    }
  }
  const counts = new Map()
  const seen = new Map()
  for (const m of marks) counts.set(m.personId, (counts.get(m.personId) ?? 0) + 1)
  return marks.map((m) => {
    const total = counts.get(m.personId) ?? 1
    let label = m.name
    if (total > 1) {
      const at = (seen.get(m.personId) ?? 0) + 1
      seen.set(m.personId, at)
      label = `${m.name} #${at}`
    }
    return { ...m, label }
  })
})

/* 現在正在輸入金額／備註的那一個標記 */
const activeBillEntry = computed(() => {
  const key = String(activeBillMarkId.value ?? '')
  return key ? (billEntries.value[key] ?? null) : null
})

/* 這筆記錄已取消同步的標記 id（在分配頁刪掉該列時記錄下來） */
function unlinkedBillSet(record) {
  return new Set(Array.isArray(record?.unlinkedBillMarks) ? record.unlinkedBillMarks : [])
}

/* 草稿或已完成分配裡原本就有的標記列：優先以 billMarkId 對應；舊資料沒有 billMarkId 時用 billPersonId 對應 */
function adoptedBillRows(record) {
  const byMark = new Map()
  const byPerson = new Map()
  const rows = [
    ...normalizeSplitDraftRows(record?.splitDraft),
    ...normalizeSplitDraftRows(record?.splits),
  ]
  for (const row of rows) {
    const markId = String(row.billMarkId ?? '').trim()
    const pid =
      String(row.billPersonId ?? '') ||
      (row.beneficiaryIds?.length === 1 ? row.beneficiaryIds[0] : '')
    if (markId && !byMark.has(markId)) byMark.set(markId, row)
    if (pid && !byPerson.has(pid)) byPerson.set(pid, row)
  }
  return { byMark, byPerson }
}

/* 每一個人物標記寫成一列分配草稿（同一名字重複標記就有幾筆），保留非標記產生的列；
   已取消同步的標記（在分配頁被刪除）不再建立列 */
function syncBillToSplit() {
  const record = viewing.value
  if (!record || record.locked) return
  const unlinked = unlinkedBillSet(record)
  const marks = markBillMarks.value.filter((m) => !unlinked.has(m.key))
  const adopted = adoptedBillRows(record)
  const legacyConsumed = new Set()
  const kept = []
  for (const row of normalizeSplitDraftRows(record.splitDraft)) {
    const markId = String(row.billMarkId ?? '').trim()
    const pid = String(row.billPersonId ?? '')
    if (markId) continue /* 由下面重新產生；標記被刪掉的也一併移除 */
    if (pid && !legacyConsumed.has(pid) && marks.some((m) => m.personId === pid)) {
      legacyConsumed.add(pid) /* 舊草稿升級成以 mark.id 為鍵 */
      continue
    }
    if (pid) continue /* 舊的標記列、標記已不存在 → 移除 */
    kept.push(row)
  }
  const legacyUsed = new Set()
  const billRows = marks.map((m) => {
    let prev = adopted.byMark.get(m.key)
    if (!prev && legacyConsumed.has(m.personId) && !legacyUsed.has(m.personId)) {
      prev = adopted.byPerson.get(m.personId)
      legacyUsed.add(m.personId)
    }
    const entry = billEntries.value[m.key] ?? { amountText: '', content: '' }
    return {
      id: prev?.id ?? uid(),
      billMarkId: m.key,
      billPersonId: m.personId,
      beneficiaryIds: [m.personId],
      amountText: String(entry.amountText ?? ''),
      content: String(entry.content ?? ''),
    }
  })
  const next = [...billRows, ...kept]
  if (splitRecord.value === record && splitDraft.value.length) {
    /* 分配頁正開著：同步由標記建立的列，其餘正在編輯的列與順序都保留 */
    const live = splitDraft.value
    const validMarkIds = new Set(marks.map((m) => m.key))
    for (let i = live.length - 1; i >= 0; i--) {
      const id = String(live[i].billMarkId ?? '').trim()
      if (id && !validMarkIds.has(id)) live.splice(i, 1)
    }
    const liveById = new Map(live.map((r) => [r.id, r]))
    const nextById = new Map(next.map((r) => [r.id, r]))
    for (const row of live) {
      if (!row.billMarkId) continue
      const source = nextById.get(row.id)
      if (!source) continue
      if (row.amountText !== source.amountText) row.amountText = source.amountText
      if (row.content !== source.content) row.content = source.content
    }
    for (const row of next) {
      if (!row.billMarkId || liveById.has(row.id)) continue
      live.push(row)
    }
    record.splitDraft = normalizeSplitDraftRows(live)
  } else {
    record.splitDraft = next
  }
}

const markPerson = computed(() => persons.value.find((p) => p.id === markPersonId.value) ?? null)
/* 正在「選好人物、等使用者點圖片」的放標記狀態 */
const markPlacing = computed(
  () => markPanelOpen.value && !markTextMode.value && !!markPerson.value && !viewing.value?.locked,
)

/* 目前選取的標記：面板第二行工具列（透明化／放大／縮小／移除）與第三行顏色列都是操作它 */
const selectedMark = computed(
  () => currentMarks.value.find((m) => m.id === selectedMarkId.value) ?? null,
)

/* 非標記模式點標籤時，左上角只讀資訊卡要顯示的名字／金額／內容 */
const markInfo = computed(() => {
  const mark = selectedMark.value
  const record = viewing.value
  if (!mark || !record || markPanelOpen.value) return null
  const name = markLabel(mark, persons.value)
  const isPerson = mark.kind === PERSON_MARK && !!mark.personId
  const { byMark, byPerson } = adoptedBillRows(record)
  const row = byMark.get(mark.id) ?? (isPerson ? byPerson.get(mark.personId) : null)
  const entry = billEntries.value[mark.id]
  const amountText = String(row?.amountText ?? entry?.amountText ?? '')
  let amount = ''
  if (amountText.trim()) {
    const ev = evalAmountExpression(amountText)
    amount = ev.ok ? formatAmount(ev.value) : amountText
  }
  return {
    name,
    isPerson,
    amount,
    content: String(row?.content ?? entry?.content ?? '').trim(),
    color: mark.color || (isPerson ? markColorFor(mark.personId) : '#fff7cc'),
  }
})

/* 只有「標記模式打開、而且這筆沒有鎖定」時才能移動／縮放／改色／刪除標記 */
const canEditMarks = computed(() => markPanelOpen.value && !viewing.value?.locked)

/* 顏色列／透明化目前顯示的值（沒有選標記時顯示「新標記預設」） */
const selectedColorValue = computed(() => {
  const mark = selectedMark.value
  if (!mark) {
    return colorTarget.value === 'text' ? markDefaultTextColor.value : markDefaultColor.value
  }
  return (colorTarget.value === 'text' ? mark.textColor : mark.color) || '#2f6f4e'
})
const selectedColorIsCustom = computed(
  () => !!selectedMark.value && !PICKER_COLORS.includes(selectedColorValue.value),
)
const opacityShown = computed(() =>
  selectedMark.value ? (selectedMark.value.opacity ?? 100) : markDefaultOpacity.value,
)

/* 設定頁的預設顏色列 */
const defaultColorValue = computed(() =>
  defaultColorTarget.value === 'text' ? markDefaultTextColor.value : markDefaultColor.value,
)
const defaultColorIsCustom = computed(() => !PICKER_COLORS.includes(defaultColorValue.value))

function setDefaultOpacity(value) {
  markDefaultOpacity.value = clampMarkOpacity(value)
}

function onDefaultOpacityNumber(event) {
  const raw = String(event.target.value ?? '').trim()
  if (raw === '') return
  const n = Number(raw)
  if (!Number.isFinite(n)) return
  markDefaultOpacity.value = clampMarkOpacity(n)
  if (Number(event.target.value) !== markDefaultOpacity.value) {
    event.target.value = String(markDefaultOpacity.value)
  }
}

function onDefaultOpacityCommit(event) {
  event.target.value = String(markDefaultOpacity.value)
}

function setDefaultColor(value) {
  const hex = normalizeHexColor(value)
  if (!hex) return
  if (defaultColorTarget.value === 'text') markDefaultTextColor.value = hex
  else markDefaultColor.value = hex
}

/* 新標記套用設定頁的預設外觀（舊標記不會被改） */
function applyNewMarkDefaults(mark) {
  if (!mark) return mark
  mark.color = markDefaultColor.value
  mark.textColor = markDefaultTextColor.value
  mark.opacity = clampMarkOpacity(markDefaultOpacity.value)
  return mark
}

/* 人物清單改成只點名字選取：點一下選取、再點一下取消（一次只選一位，建立標記後自動取消選取） */
function toggleMarkPerson(id) {
  markPersonId.value = markPersonId.value === id ? '' : id
}

/* 按 T+ 圖示：隱藏人物名字、輸入框放大到整行並聚焦；加入文字（或再按一次 T+／Esc）後回到正常 */
function openTextMode() {
  if (viewing.value?.locked) return
  markPersonId.value = ''
  markTextMode.value = true
  nextTick(() => markInputEl.value?.focus?.())
}

function closeTextMode() {
  markTextMode.value = false
  markText.value = ''
  markInputEl.value?.blur?.()
}

function onAddTextClick() {
  if (viewing.value?.locked) return
  if (!markTextMode.value) {
    openTextMode()
    return
  }
  if (!markText.value.trim()) {
    closeTextMode()
    return
  }
  addTextMark()
}

/* ---------- 標記金額輸入：標記模式下永遠顯示，與分配金額頁雙向同步 ---------- */
function initBillEntries() {
  const { byMark } = adoptedBillRows(viewing.value)
  const entries = {}
  for (const m of markBillMarks.value) {
    const row = byMark.get(m.key)
    entries[m.key] = { amountText: row?.amountText ?? '', content: row?.content ?? '' }
  }
  billEntries.value = entries
  if (!markBillMarks.value.some((m) => m.key === activeBillMarkId.value)) {
    activeBillMarkId.value = markBillMarks.value[0]?.key ?? ''
  }
}

function selectBillMark(key) {
  activeBillMarkId.value = String(key ?? '')
  selectedMarkId.value = String(key ?? '')
}

/* 若這個標記之前在分配頁被移除而取消同步，使用者重新輸入時恢復同步 */
function relinkBillMark(markId) {
  const record = viewing.value
  if (!record?.unlinkedBillMarks?.includes(markId)) return
  record.unlinkedBillMarks = record.unlinkedBillMarks.filter((id) => id !== markId)
}

function onBillAmountInput(event) {
  const entry = activeBillEntry.value
  if (!entry) return
  entry.amountText = event.target.value
  if (event.target.value.trim()) relinkBillMark(activeBillMarkId.value)
  syncBillToSplit()
}

function onBillContentInput(event) {
  const entry = activeBillEntry.value
  if (!entry) return
  entry.content = event.target.value
  if (event.target.value.trim()) relinkBillMark(activeBillMarkId.value)
  syncBillToSplit()
}

/* 標記增刪／人物改名時：保留原本輸入過的金額，標記沒有了就跟著移除那一列 */
watch(markBillMarks, (marks) => {
  const { byMark } = adoptedBillRows(viewing.value)
  const entries = {}
  for (const m of marks) {
    const old = billEntries.value[m.key]
    const row = byMark.get(m.key)
    entries[m.key] = old ?? { amountText: row?.amountText ?? '', content: row?.content ?? '' }
  }
  billEntries.value = entries
  if (!marks.some((m) => m.key === activeBillMarkId.value)) {
    activeBillMarkId.value = marks[0]?.key ?? ''
  }
  if (markPanelOpen.value && !viewing.value?.locked) syncBillToSplit()
})

/* 打開標記模式：從已存的分配／草稿載入金額並建立同步列 */
watch(markPanelOpen, (open) => {
  if (open && !viewing.value?.locked) {
    initBillEntries()
    syncBillToSplit()
  }
})

/** 舊資料沒有 marks 欄位：打開看圖時補上空陣列（Vue 3 會追蹤新屬性） */
function ensureMarks(record) {
  if (!record) return
  if (!Array.isArray(record.marks)) record.marks = []
  for (const img of record.extraImages ?? []) {
    if (!Array.isArray(img.marks)) img.marks = []
  }
}

/** 每次打開／關掉看圖、換圖片時，把標記的操作狀態清乾淨（標記本身不會動） */
function resetMarkUi(record = viewing.value) {
  endMarkDrag()
  ensureMarks(record)
  markPanelOpen.value = false
  markPersonId.value = ''
  markText.value = ''
  markTextMode.value = false
  billEntries.value = {}
  activeBillMarkId.value = ''
  selectedMarkId.value = ''
  colorTarget.value = 'mark'
}

function openViewer(record) {
  if (!record.url) return
  viewing.value = record
  viewIndex.value = 0
  viewerMsg.value = ''
  zoom.value = 1
  resetMarkUi(record)
  nextTick(() => {
    viewerEl.value.showModal()
    syncScrollLock()
  })
}

function closeViewer() {
  viewerEl.value?.close()
}

/* 看圖關掉（按關閉、按 Esc、手機點圖…都走這裡）：清狀態並確保標記已寫進本機 */
function onViewerClosed() {
  resetMarkUi()
  viewing.value = null
  persist()
  /* 從分配頁面開圖片回來：把標記金額同步的草稿讀回還開著的分配頁面 */
  if (splitRecord.value) splitDraft.value = normalizeSplitDraftRows(splitRecord.value.splitDraft)
  /* 看圖關掉後如果沒有其他彈窗就解鎖背景並還原捲動位置 */
  syncScrollLock()
}

/* 換上一張／下一張（繞回去） */
function stepImage(delta) {
  const total = viewingImages.value.length
  if (total < 2) return
  endMarkDrag()
  selectedMarkId.value = ''
  viewIndex.value = (viewIndex.value + delta + total) % total
  viewerMsg.value = ''
}

/** 把目前這張換成主要圖片（縮圖、OCR 都用它） */
function setViewerImageAsMain() {
  const record = viewing.value
  const image = currentImage.value
  if (!record || !image || image.isMain) return
  const { main, extras } = promoteImage(record, image.id)
  record.file = main.file
  record.url = main.url
  record.hash = main.hash
  record.fileTime = main.fileTime
  record.fileTimeSource = main.fileTimeSource
  record.marks = main.marks
  record.extraImages = extras
  /* 主要圖片換人了 → 用新的一張重新辨識金額與時間（自己填過的內容不覆蓋） */
  markPendingOcr(record)
  viewIndex.value = 0
  selectedMarkId.value = ''
  viewerMsg.value = '已設為縮圖，並重新辨識這一張的金額與時間'
  runOcr()
}

/** 刪掉目前這張圖片；按確認前先關掉對話框，免得確認視窗被壓在下面 */
async function deleteViewerImage() {
  const record = viewing.value
  const image = currentImage.value
  if (!record || !image) return
  const wasMain = image.isMain
  const at = viewIndex.value
  const remaining = viewingImages.value.length - 1
  closeViewer()
  await nextTick()
  const ok = await askConfirm({
    title: '刪除這張圖片？',
    text:
      `這張圖片會從「${record.fileName}」移除` +
      (remaining > 0
        ? wasMain
          ? '，並改用下一張當縮圖。'
          : `，這筆記錄還有 ${remaining} 張圖片。`
        : '，這筆記錄就變成沒有圖片的記錄（欄位資料都留著）。'),
    confirmText: '刪除',
    icon: 'warning',
  })
  if (!ok) {
    reopenViewer(record, at)
    return
  }
  const { main, extras, removed } = removeImage(record, image.id)
  record.file = main.file
  record.url = main.url
  record.hash = main.hash
  record.fileTime = main.fileTime
  record.fileTimeSource = main.fileTimeSource
  record.marks = main.marks
  record.extraImages = extras
  revoke(removed?.url)
  /* 刪掉的是主要圖片而且還有別的圖片 → 新的主要圖片要重新辨識 */
  if (wasMain && main.file) {
    markPendingOcr(record)
    runOcr()
  }
  const nextAt = Math.min(at, recordImages(record).length - 1)
  if (record.url) reopenViewer(record, nextAt)
}

/** 重新打開看圖（刪圖片時關掉過） */
function reopenViewer(record, index = 0) {
  if (!record?.url) return
  viewing.value = record
  viewIndex.value = Math.max(0, Math.min(index, recordImages(record).length - 1))
  zoom.value = 1
  viewerMsg.value = ''
  resetMarkUi(record)
  nextTick(() => {
    viewerEl.value?.showModal()
    syncScrollLock()
  })
}

/* ---------- 普通文字模式：沒有圖片的那一列按「無」補圖 ---------- */
const plainPickEl = ref(null)
let plainPickTarget = null

function pickPlainImage(record) {
  if (record.locked) return
  plainPickTarget = record
  plainPickEl.value?.click()
}

function onPlainPick(event) {
  const files = [...(event.target.files ?? [])]
  event.target.value = ''
  const record = plainPickTarget
  plainPickTarget = null
  if (files.length && record) attachImage(record, files)
}

/* 在看圖頁後期補上圖片（可以一次選多張） */
async function addViewerImages(event) {
  const files = [...(event.target.files ?? [])]
  event.target.value = ''
  return addViewerFiles(viewing.value, files)
}

async function addViewerFiles(record, files) {
  if (!record || !files.length) return
  const notices = []
  const added = []
  for (const file of files) {
    try {
      let picked = file
      if (await isHeic(picked)) {
        try {
          picked = await heicToJpeg(picked)
        } catch {
          /* 解不開就用原檔，下面 canDecode 會擋 */
        }
      }
      if (!(await canDecode(picked))) {
        notices.push(`${file.name}：這個瀏覽器讀不到`)
        continue
      }
      const hash = await hashFile(picked)
      const twin = findImageOwner(records.value, hash)
      if (twin) {
        notices.push(
          `${file.name}：已經用在「${twin.record.fileName}」（${
            seqLabels.value.get(twin.record.id) ?? ''
          }）`,
        )
        continue
      }
      const time = await readImageTime(picked)
      added.push({
        id: uid(),
        file: picked,
        url: URL.createObjectURL(picked),
        fileName: file.name,
        hash,
        fileTime: time.ms,
        fileTimeSource: time.source,
        marks: [],
      })
    } catch (e) {
      notices.push(`${file.name}：${e?.message ?? e}`)
    }
  }
  if (added.length) {
    record.extraImages = [...(record.extraImages ?? []), ...added]
    viewerMsg.value = `已加入 ${added.length} 張圖片`
  }
  if (notices.length) {
    viewerMsg.value = `${viewerMsg.value ? `${viewerMsg.value}；` : ''}${notices.join('；')}`
  }
  return added.length
}

function pasteViewerImages() {
  const record = viewing.value
  if (!record || record.locked) return
  pasteImages(record)
}

/* ---------- 看圖標記：按鈕、放標記、移動、縮放、刪除 ---------- */
function toggleMarkPanel() {
  if (viewing.value?.locked) return
  markPanelOpen.value = !markPanelOpen.value
  if (!markPanelOpen.value) {
    endMarkDrag()
    markPersonId.value = ''
    markText.value = ''
    markTextMode.value = false
    selectedMarkId.value = ''
  }
}

const markLabelOf = (mark) => markLabel(mark, persons.value)

function markAria(mark) {
  const kind = mark.kind === PERSON_MARK ? '人物標記' : '文字標記'
  return `${kind}：${markLabelOf(mark)}`
}

/* 標記的位置（圖片相對座標）、大小（倍率×圖片縮放）、底色與文字顏色 → 實際樣式
   大小要乘上 zoom：圖片放大縮小時，標記在圖片上的相對大小不變（跟圖片一起縮放），位置也用 % 固定 */
function markStyle(mark) {
  const scale = mark.scale || 1
  const isPerson = mark.kind === PERSON_MARK
  return {
    left: `${mark.x * 100}%`,
    top: `${mark.y * 100}%`,
    '--mark-color': mark.color || (isPerson ? markColorFor(mark.personId) : '#fff7cc'),
    '--mark-text-color': mark.textColor || (isPerson ? '#ffffff' : '#3d3200'),
    fontSize: `${Math.round(15 * scale * (zoom.value || 1) * 100) / 100}px`,
  }
}

/* 透明化：標記的透明度（1～100 → 0.01～1），套在標記本體上（選取外框與縮放圓點不受影響） */
const markOpacity = (mark) => (Number(mark?.opacity ?? 100) || 100) / 100

/* 右下角的縮放圓點：太靠右／下就翻到另一邊，才不會被圖片邊緣切掉 */
function markResizeClass(mark) {
  return {
    'is-left': mark.x > 0.92,
    'is-top': mark.y > 0.92,
  }
}

/* 點圖片：正在放人物標記 → 放一個；否則點空白處取消選取（面板開著時不要誤關看圖） */
function onCanvasClick(event) {
  if (!viewing.value) return
  if (markPlacing.value) {
    placePersonMarkAt(event)
    return
  }
  if (selectedMarkId.value) {
    selectedMarkId.value = ''
    return
  }
  if (markPanelOpen.value) return
  onViewerImageClick()
}

function placePersonMarkAt(event) {
  const person = markPerson.value
  const canvas = canvasEl.value
  if (!person || !canvas) return
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const mark = applyNewMarkDefaults(
    createPersonMark(
      person,
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    ),
  )
  if (!mark) return
  currentMarks.value.push(mark)
  selectedMarkId.value = mark.id
  /* 建立標記後取消人物選取（下一次點圖片不會又放一個，要再標記得重新勾選人物） */
  markPersonId.value = ''
}

/* 文字標記先放在「現在看得到的畫面中央」；連續加的時候會錯開，不會疊在一起 */
function nextTextPosition() {
  const stage = stageEl.value
  const canvas = canvasEl.value
  let x = 0.5
  let y = 0.5
  if (stage && canvas) {
    const sr = stage.getBoundingClientRect()
    const cr = canvas.getBoundingClientRect()
    if (cr.width > 0 && cr.height > 0) {
      x = (sr.left + stage.clientWidth / 2 - cr.left) / cr.width
      y = (sr.top + stage.clientHeight / 2 - cr.top) / cr.height
    }
  }
  x = Math.min(0.92, Math.max(0.08, x))
  y = Math.min(0.92, Math.max(0.08, y))
  const marks = currentMarks.value
  for (let i = 0; i < 12; i++) {
    const clash = marks.some((m) => Math.abs(m.x - x) < 0.04 && Math.abs(m.y - y) < 0.04)
    if (!clash) break
    y = y + 0.07 <= 0.92 ? y + 0.07 : 0.08
    x = x + 0.04 <= 0.92 ? x + 0.04 : 0.08
  }
  return { x, y }
}

function addTextMark() {
  const record = viewing.value
  const text = markText.value.trim()
  if (!record || record.locked || !text) return
  const pos = nextTextPosition()
  const mark = applyNewMarkDefaults(createTextMark(text, pos.x, pos.y))
  if (!mark) return
  currentMarks.value.push(mark)
  selectedMarkId.value = mark.id
  markText.value = ''
  /* 加入後回到正常：收輸入框、人物名字重新顯示 */
  markTextMode.value = false
  markInputEl.value?.blur?.()
}

function scaleMarkBy(mark, factor) {
  if (!canEditMarks.value) return
  scaleMarkByFactor(mark, factor)
}

/* 顏色列：點 7 個預設色或自訂色，套用到「標記底色」或「文字顏色」 */
function pickMarkColor(hex) {
  const mark = selectedMark.value
  if (!mark || !canEditMarks.value) return
  setMarkColor(mark, hex, colorTarget.value)
}

function onCustomColor(event) {
  pickMarkColor(event.target.value)
}

function scaleSelectedMark(factor) {
  const mark = selectedMark.value
  if (!mark) return
  scaleMarkBy(mark, factor)
}

function removeSelectedMark() {
  const mark = selectedMark.value
  if (!mark) return
  removeMark(mark)
}

/* 透明化滑桿（1～100）：拖動時即時套用到選取的標記 */
function onOpacityRange(event) {
  const mark = selectedMark.value
  if (!mark || !canEditMarks.value) return
  setMarkOpacity(mark, event.target.value)
}

/* 透明化數字框：可以自己打 1～100；打到一半（空字串）先不動，超出範圍會被拉回 1～100 */
function onOpacityNumber(event) {
  const mark = selectedMark.value
  if (!mark || !canEditMarks.value) return
  const raw = String(event.target.value ?? '').trim()
  if (raw === '') return
  const n = Number(raw)
  if (!Number.isFinite(n)) return
  setMarkOpacity(mark, n)
  if (Number(event.target.value) !== mark.opacity) event.target.value = String(mark.opacity)
}

/* 離開數字框（或按 Enter）時，把空字串／不完整的內容還原成目前的透明度 */
function onOpacityCommit(event) {
  const mark = selectedMark.value
  if (!mark) return
  event.target.value = String(mark.opacity ?? 100)
}

function removeMark(mark) {
  if (!canEditMarks.value) return
  const list = currentMarks.value
  const at = list.findIndex((m) => m.id === mark.id)
  if (at >= 0) list.splice(at, 1)
  if (selectedMarkId.value === mark.id) selectedMarkId.value = ''
  if (draggingMarkId.value === mark.id) endMarkDrag()
}

/* 拖曳移動與拖圓點縮放：用 Pointer Events，滑鼠與觸控都同一套 */
let markDrag = null

function onMarkPointerMove(event) {
  const s = markDrag
  if (!s || event.pointerId !== s.pointerId) return
  const canvas = canvasEl.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  if (s.mode === 'move') {
    moveMarkBy(
      s.mark,
      s.startX,
      s.startY,
      event.clientX - s.clientX,
      event.clientY - s.clientY,
      rect.width,
      rect.height,
    )
  } else {
    const cx = rect.left + s.mark.x * rect.width
    const cy = rect.top + s.mark.y * rect.height
    const dist = Math.hypot(event.clientX - cx, event.clientY - cy)
    scaleMarkFromDistance(s.mark, s.startScale, s.startDist, dist)
  }
}

function onMarkPointerEnd(event) {
  if (!markDrag || (event && event.pointerId !== markDrag.pointerId)) return
  endMarkDrag()
}

function endMarkDrag() {
  markDrag = null
  draggingMarkId.value = ''
  window.removeEventListener('pointermove', onMarkPointerMove)
  window.removeEventListener('pointerup', onMarkPointerEnd)
  window.removeEventListener('pointercancel', onMarkPointerEnd)
}

function beginMarkDrag(state, event) {
  endMarkDrag()
  markDrag = { ...state, pointerId: event.pointerId }
  draggingMarkId.value = state.mark.id
  window.addEventListener('pointermove', onMarkPointerMove)
  window.addEventListener('pointerup', onMarkPointerEnd)
  window.addEventListener('pointercancel', onMarkPointerEnd)
}

/* 點／鍵盤選到一個標記：
   - 標記模式：順便把「標記金額」輸入列切到這一個標記（同人多重複標記也不會混到一起）
   - 非標記模式：只是選取查看左上角資訊卡，不能移動／縮放／刪除 */
function selectMark(mark) {
  if (!mark) return
  if (!canEditMarks.value) {
    if (!markPanelOpen.value && !viewing.value?.locked) selectedMarkId.value = mark.id
    return
  }
  selectedMarkId.value = mark.id
  if (mark.kind === PERSON_MARK && mark.personId) {
    activeBillMarkId.value = String(mark.id)
  }
}

function startMarkDrag(event, mark) {
  /* 沒有打開標記模式（或這筆鎖定）時，不能移動標記 */
  if (!canEditMarks.value) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  event.stopPropagation()
  event.preventDefault()
  selectMark(mark)
  try {
    event.currentTarget.setPointerCapture?.(event.pointerId)
  } catch {
    /* 抓不到就算了，window 的監聽還是收得到 */
  }
  beginMarkDrag(
    {
      mode: 'move',
      mark,
      clientX: event.clientX,
      clientY: event.clientY,
      startX: mark.x,
      startY: mark.y,
    },
    event,
  )
}

function startMarkResize(event, mark) {
  /* 沒有打開標記模式（或這筆鎖定）時，不能縮放標記 */
  if (!canEditMarks.value) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  event.stopPropagation()
  event.preventDefault()
  const canvas = canvasEl.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const cx = rect.left + mark.x * rect.width
  const cy = rect.top + mark.y * rect.height
  const startDist = Math.hypot(event.clientX - cx, event.clientY - cy)
  if (startDist < 6) return
  selectedMarkId.value = mark.id
  try {
    event.currentTarget.setPointerCapture?.(event.pointerId)
  } catch {
    /* 同上 */
  }
  beginMarkDrag({ mode: 'resize', mark, startScale: mark.scale || 1, startDist }, event)
}

const zoomBy = (factor) => {
  zoom.value = Math.min(6, Math.max(0.25, Number((zoom.value * factor).toFixed(3))))
}
const resetZoom = () => (zoom.value = 1)
/* 手機版（RWD）：點圖片就等於按關閉；桌機版不變，點圖不會關 */
const onViewerImageClick = () => {
  if (window.matchMedia?.('(max-width: 560px)').matches) viewerEl.value?.close()
}

/* ---------- 受益人金額分配（splits）：主頁受益人右邊的「更多」 ---------- */
const splitDialogEl = ref(null)
const splitRecord = ref(null)
const splitDraft = ref([])
const splitListEl = ref(null)

const splitBeneficiaries = computed(() => {
  const record = splitRecord.value
  if (!record) return []
  const ids = new Set(record.beneficiaryIds ?? [])
  return persons.value.filter((p) => ids.has(p.id))
})

function splitPersonName(id) {
  return (
    persons.value.find((p) => p.id === id)?.name ??
    splitRecord.value?.personNames?.[id] ??
    ''
  )
}

/* 上方一欄顯示的受益人（已選的受益人＋分配列裡出現過的人） */
const splitSummaryPeople = computed(() => {
  const base = splitBeneficiaries.value.map((p) => ({ id: p.id, name: p.name }))
  const known = new Set(base.map((p) => p.id))
  for (const row of splitDraft.value) {
    for (const id of row.beneficiaryIds) {
      if (known.has(id)) continue
      known.add(id)
      base.push({ id, name: splitPersonName(id) || id })
    }
  }
  return base
})

/* 每一列的下拉選單（可多選）：這筆記錄的受益人；列裡已經有的人也要列出來才取消得掉 */
function splitRowOptions(row) {
  const base = splitBeneficiaries.value.map((p) => ({ id: p.id, name: p.name }))
  const known = new Set(base.map((p) => p.id))
  for (const id of row?.beneficiaryIds ?? []) {
    if (known.has(id)) continue
    known.add(id)
    base.push({ id, name: splitPersonName(id) || id })
  }
  return base
}

/* 即時檢查：每列的運算結果、合計、每位受益人的金額、差額、可不可以儲存 */
const splitValidation = computed(() => validateSplitDraft(splitDraft.value, splitRecord.value?.amount))

/* 空白金額欄的灰色 placeholder：即時顯示「尚差」的金額（任一列沒填都適用） */
const splitEmptyPlaceholder = computed(() => {
  const v = splitValidation.value
  const diff = v.target - v.total
  return diff > 0.005 ? formatAmount(diff) : '0.00'
})

/* 分配頁正在編輯的內容回寫到標記金額輸入（雙向同步） */
watch(
  splitDraft,
  (rows) => {
    const record = splitRecord.value
    if (!record || viewing.value !== record) return
    const { byMark } = adoptedBillRows({ splitDraft: rows })
    const unlinked = unlinkedBillSet(record)
    for (const [markId, row] of byMark) {
      if (unlinked.has(markId)) continue
      const prev = billEntries.value[markId] ?? { amountText: '', content: '' }
      if (prev.amountText !== row.amountText || prev.content !== row.content) {
        billEntries.value[markId] = { amountText: row.amountText, content: row.content }
      }
    }
  },
  { deep: true },
)
const splitRowInfo = computed(() => {
  const map = new Map()
  for (const row of splitValidation.value.rows) map.set(row.id, row)
  return map
})

const splitStatus = computed(() => {
  const v = splitValidation.value
  const record = splitRecord.value
  const rawAmount = String(record?.amount ?? '').trim()
  const hasTarget = Number.isFinite(Number(rawAmount)) && Number(rawAmount) > 0
  /* 誤差金額（只算已填好的列）：不管是「尚差」還是「超出」都一起顯示 */
  const diffText =
    Math.abs(v.diff) < 0.005
      ? '差額 0'
      : v.diff < 0
        ? `尚差 ${formatAmount(Math.abs(v.diff))}`
        : `超出 ${formatAmount(v.diff)}`
  if (!v.allValid) return { kind: 'err', text: `沒填好（${diffText}）` }
  if (!hasTarget) return { kind: 'warn', text: v.total === 0 ? '主頁尚未填付款金額' : '付款金額不是有效數字' }
  if (Math.abs(v.diff) < 0.005) return { kind: 'ok', text: '總和等於付款金額' }
  if (v.diff < 0) return { kind: 'warn', text: `尚差 ${formatAmount(Math.abs(v.diff))}` }
  return { kind: 'err', text: `超出 ${formatAmount(v.diff)}` }
})

/* 金額輸入框是運算式時（或格式錯誤）才顯示「= 結果」 */
function splitShowCalc(row) {
  const info = splitRowInfo.value.get(row.id)
  const text = String(row.amountText ?? '').trim()
  if (!text) return false
  if (info && !info.eval.ok) return true
  return /[+\-*/()（）×÷−＋]/.test(text)
}

function openSplitDialog(record) {
  if (!record || record.locked) return
  record.splits = normalizeSplits(record.splits)
  /* 上次沒填完就關掉的草稿（保留所有輸入）優先載入；沒有草稿才用已完成的分配或平均預填 */
  record.splitDraft = normalizeSplitDraftRows(record.splitDraft)
  let draft
  if (record.splitDraft.length) {
    draft = record.splitDraft.map((row) => ({
      ...row,
      beneficiaryIds: [...row.beneficiaryIds],
      open: false,
    }))
  } else if (record.splits.length) {
    draft = record.splits.map((s) => ({
      id: s.id,
      beneficiaryIds: [...s.beneficiaryIds],
      amountText: s.amountText,
      content: s.content,
      ...(s.billMarkId ? { billMarkId: s.billMarkId, billPersonId: s.billPersonId ?? '' } : {}),
      open: false,
    }))
  } else if (record.allBeneficiariesSelected) {
    /* 使用者按了「全選」：分配頁保持空白，不自動建立名字／金額列 */
    draft = []
  } else {
    draft = equalSplitRows(record.amount, record.beneficiaryIds ?? []).map((row) => ({ ...row, open: false }))
  }
  splitRecord.value = record
  splitDraft.value = draft
  nextTick(() => {
    splitDialogEl.value?.showModal()
    /* 背景捲動鎖由 scrollLock 全域處理（dialog[open] 一出現就鎖住背景） */
    syncScrollLock()
  })
}

function closeSplitDialog() {
  splitDialogEl.value?.close()
}

/*
 * 關掉分配頁面（✕／關閉／Esc 都算）：不清空資料。
 *   - 每列都填好而且總和等於付款金額 → 直接存成完成的分配
 *   - 還沒填好 → 存成未完成草稿（record.splitDraft），主頁付款金額旁會顯示「未完成」
 */
function persistSplitOnClose(record, draft) {
  if (!record) return
  const rows = normalizeSplitDraftRows(draft)
  if (!rows.length) {
    if (record.splitDraft?.length) record.splitDraft = []
    return
  }
  const v = validateSplitDraft(rows, record.amount)
  if (v.matches) {
    record.splits = splitsFromDraftRows(rows)
    record.splitDraft = []
  } else {
    record.splitDraft = rows.map((row) => ({ ...row, beneficiaryIds: [...row.beneficiaryIds] }))
  }
}

function onSplitDialogClosed() {
  const record = splitRecord.value
  const draft = splitDraft.value
  if (record) persistSplitOnClose(record, draft)
  splitRecord.value = null
  splitDraft.value = []
  syncScrollLock()
}

/* 金額輸入框右邊的小 ×：清空這一列的金額，游標留在欄位裡 */
function clearSplitAmount(row) {
  row.amountText = ''
  nextTick(() => {
    const input = splitListEl.value?.querySelector(
      `.split-row[data-split-id="${row.id}"] .split-amount-input`,
    )
    input?.focus?.()
  })
}

/* 分配頁面裡的「圖片」按鈕：打開跟主頁同一個看圖頁面，不關閉分配頁面；關掉看圖後會回到分配頁面 */
function openViewerFromSplit() {
  const record = splitRecord.value
  if (!record?.url) return
  /* 分配頁正在編輯的草稿先寫回記錄，等等從標記金額同步時才不會被覆蓋掉 */
  record.splitDraft = normalizeSplitDraftRows(splitDraft.value)
  openViewer(record)
}

function toggleSplitPicker(row) {
  row.open = !row.open
}

function toggleSplitBeneficiary(row, id) {
  const at = row.beneficiaryIds.indexOf(id)
  if (at < 0) row.beneficiaryIds.push(id)
  else row.beneficiaryIds.splice(at, 1)
}

/* 「＋」圖示：按一次就新增一列（受益人／金額／內容） */
function addSplitRow() {
  const ids = splitBeneficiaries.value
  splitDraft.value.push({
    id: uid(),
    beneficiaryIds: ids.length === 1 ? [ids[0].id] : [],
    amountText: '',
    content: '',
    open: false,
  })
  nextTick(() => {
    const rows = splitListEl.value?.querySelectorAll('.split-row')
    rows?.[rows.length - 1]?.scrollIntoView({ block: 'nearest' })
  })
}

/* 在分配頁刪掉由標記建立的列：取消該標記的同步，並清空對應標籤的金額與備註 */
function unlinkBillMark(markId) {
  const record = splitRecord.value || viewing.value
  if (record) {
    const list = unlinkedBillSet(record)
    list.add(markId)
    record.unlinkedBillMarks = [...list]
    if (record.splitDraft?.length) {
      record.splitDraft = record.splitDraft.filter((r) => String(r.billMarkId ?? '') !== markId)
    }
    if (record.splits?.length) {
      record.splits = record.splits.filter((s) => String(s.billMarkId ?? '') !== markId)
    }
  }
  if (billEntries.value[markId]) {
    billEntries.value[markId] = { amountText: '', content: '' }
  }
}

function removeSplitRow(row) {
  const at = splitDraft.value.findIndex((r) => r.id === row.id)
  if (at < 0) return
  splitDraft.value.splice(at, 1)
  const markId = String(row.billMarkId ?? '').trim()
  if (markId) unlinkBillMark(markId)
}

/* 完成：總和一定要等於付款金額、每列都要有受益人與有效金額，才寫回記錄 */
function saveSplits() {
  const record = splitRecord.value
  const v = splitValidation.value
  if (!record || !v.matches) return
  record.splits = splitsFromDraftRows(splitDraft.value)
  /* 完成後就不再有未完成草稿 */
  record.splitDraft = []
  splitDraft.value = []
  closeSplitDialog()
}

/* ---------- 刷新：加到手機主畫面之後沒有網址列，也沒有下拉重新整理 ---------- */
const refreshing = ref(false)

async function refreshApp() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    /* 先問 Service Worker 有沒有新版，有就等它接手再重載，這樣才會真的更新 */
    const reg = navigator.serviceWorker?.getRegistration
      ? await navigator.serviceWorker.getRegistration()
      : null
    if (reg) {
      await reg.update().catch(() => {})
      if (reg.installing || reg.waiting) {
        await Promise.race([
          new Promise((resolve) =>
            navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }),
          ),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ])
      }
    }
  } catch {
    /* 隱私模式之類的：直接重載就好 */
  }
  /* 重載沒有發生（例如被擋下來）也要把按鈕恢復成可以按 */
  refreshing.value = false
  location.reload()
}

/* ---------- 重置：只重置「目前分頁」，不影響其他分頁與全域設定 ---------- */
async function resetAll() {
  const sheet = currentSheet.value
  const sid = currentSheetId.value
  const keep = await askChecklist({
    title: `重置「${sheet?.name ?? ''}」？`,
    confirmText: '重置',
    options: [{ key: 'persons', label: '保留人物', checked: false }],
    note: `只會清空目前分頁「${sheet?.name ?? ''}」的付款記錄與圖片；其他分頁與全域設定（幣別、備注分類、顏色…）不受影響。不勾「保留人物」時，這個分頁的人物也會一併清掉，無法復原。`,
  })
  if (keep === null) return

  /* 先把目前記憶體的狀態寫回本機，再只刪掉這個分頁的資料 */
  await persist()
  const [recs, ps] = await Promise.all([getAll('records'), getAll('persons')])
  const mineRecs = recs.filter((r) => sheetOf(r, sid) === sid)
  const minePersons = ps.filter((p) => sheetOf(p, sid) === sid)
  for (const r of mineRecs) await del('records', r.id)
  if (!keep.persons) for (const p of minePersons) await del('persons', p.id)

  records.value.forEach((r) => revoke(r.url))
  records.value = []
  if (!keep.persons) persons.value = []
  actionNotice.value = ''
  /* 清空追蹤集合：persist() 就不會把「其他分頁」的資料當成已刪除 */
  savedSigs.clear()
  savedRecordIds = new Set()
  savedPersonIds = new Set()
  seqCounter = 0

  try {
    storageError.value = ''
    await persist()
  } catch (e) {
    storageError.value = `重置失敗：${e?.message ?? e}`
  }

  backupNotice.value = keep.persons
    ? `已重置「${sheet?.name ?? ''}」，保留人物與其他分頁`
    : `已重置「${sheet?.name ?? ''}」，其他分頁不受影響`
}

/* ---------- 匯出／匯入 ---------- */
const importInputEl = ref(null)
const backupNotice = ref('')

/* 手機／平板：用系統分享面板（iPhone 的分享畫面），桌機才直接下載 */
const useShareSheet = () =>
  window.matchMedia?.('(pointer: coarse)').matches ||
  window.matchMedia?.('(max-width: 560px)').matches

/* 匯出時把圖片壓小：等比縮到短邊至少 700px（比例不變），再降 JPEG 品質，
   目標是原始檔案的 1/3 以下。解不開的圖就原樣帶出去，至少不會掉資料。 */
const unreadableImages = []
async function encodeForExport(file) {
  try {
    const blob = await compressImage(file, { minShortSide: 700, targetRatio: 3 })
    if (blob) return { base64: await blobToBase64(blob), type: blob.type }
    return { base64: await blobToBase64(file), type: file.type }
  } catch {
    /* 單張圖讀不到（Safari 舊資料損毀）不該讓整個匯出失敗，記錄下來最後一起講 */
    unreadableImages.push(file?.name || '（沒有檔名）')
    return ''
  }
}

/**
 * 產生完整備份檔（含圖片）：「匯出」下載與 QR CODE 傳輸共用。
 * 檔名帶上「自己」的名字，方便分辨這份是誰的記錄。
 */
async function exportBackup() {
  try {
    if (!records.value.length) {
      warn('還沒有記錄', '目前沒有任何付款記錄可以匯出。')
      return
    }
    if (!(await exportAllowed())) return
    const file = await buildSheetsBackupFile(currentSheet.value ? [currentSheet.value] : [])
    const note = await handOverFile(file)
    const skipped = unreadableImages.length
      ? `\n有 ${unreadableImages.length} 張圖片讀不到、沒有放進備份：${unreadableImages
          .slice(0, 5)
          .join('、')}${unreadableImages.length > 5 ? '…' : ''}（其他資料都在）`
      : ''
    backupNotice.value = `已匯出 ${records.value.length} 筆記錄、${persons.value.length} 位人物 → ${file.name}${skipped}${note}`
  } catch (e) {
    backupNotice.value = `匯出失敗：${e?.message ?? e}`
  }
}

/**
 * 把一個檔案交給使用者：手機／平板先試系統分享面板，不行就退回下載。
 * 回傳要接在訊息後面的補充說明（沒有的話是空字串）。
 */
async function handOverFile(file) {
  const fileName = file.name
  let shareNote = ''
  if (useShareSheet() && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: fileName })
        backupNotice.value = `已開啟分享面板：${fileName}`
        return ''
      } catch (e) {
        /* 使用者按取消就不算失敗；其他錯誤則退回下載 */
        if (e?.name === 'AbortError') return '\n（已取消分享）'
        shareNote = '\n（分享面板打不開，已改成直接下載）'
      }
    }
  } else if (useShareSheet()) {
    /*
     * 手機上沒有分享面板：系統分享面板（Web Share）只在安全來源提供，
     * 用區域網的 http://192.168.x.x 開就不會有——說清楚原因，免得以為壞了。
     */
    shareNote = window.isSecureContext
      ? '\n（這個瀏覽器不支援系統分享面板，已改成直接下載）'
      : `\n（目前網址是 ${location.origin}，不是 https，瀏覽器不提供系統分享面板，已改成直接下載。用手機開 https 的網址，或加到主畫面用 App 開，就會出現分享面板）`
  }

  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.rel = 'noopener'
  /* 有些瀏覽器要求連結真的在文件裡才肯下載 */
  document.body.append(a)
  a.click()
  a.remove()
  /* 下載不是同步完成的，太早回收會讓檔案存不出來 */
  setTimeout(() => URL.revokeObjectURL(url), 10000)
  return shareNote
}

/* 匯入來源的名稱預設就是 JSON 檔名（去掉 .json），之後可以重新命名 */
const importSource = (fileName) =>
  String(fileName ?? '')
    .replace(/\.json$/i, '')
    .trim()
    .slice(0, 40) || '匯入'

/* 一次可以匯入多個 JSON：逐檔處理，遇到要對齊人物就停下來等使用者選完再換下一個 */
const importQueue = []
let importing = false

function applyImport(incoming, decisions, sourceName) {
  const before = persons.value.length
  const { persons: nextPersons, idMap } = resolvePersons(persons.value, incoming.persons, decisions)
  persons.value = nextPersons

  const { added, skipped } = mergeRecords(records.value, remapRecords(incoming.records, idMap))
  /* 匯入的看圖標記：對齊後的人物 id 跟本地不一樣，要一起換過去 */
  const remapMarksToPersons = (marks) => {
    for (const m of marks ?? []) {
      if (m.kind !== PERSON_MARK) continue
      const mapped = idMap.get(m.personId)
      if (!mapped || mapped === m.personId) continue
      const wasDefault = m.color === markColorFor(m.personId)
      m.personId = mapped
      const hit = nextPersons.find((p) => p.id === mapped)
      if (hit) m.personName = hit.name
      if (wasDefault) m.color = markColorFor(mapped)
    }
  }
  for (const r of added) {
    remapMarksToPersons(r.marks)
    for (const img of r.extraImages ?? []) remapMarksToPersons(img.marks)
    /* 金額分配列裡的人物也要換成對齊後的 id */
    if (r.splits?.length) r.splits = remapSplitPersons(normalizeSplits(r.splits), idMap)
    if (r.splitDraft?.length) r.splitDraft = remapSplitPersons(normalizeSplitDraftRows(r.splitDraft), idMap)
    records.value.push({
      ...r,
      seq: nextSeq(),
      source: sourceName || DEFAULT_SOURCE,
      url: r.file ? URL.createObjectURL(r.file) : '',
    })
  }
  if (!defaultCurrency.value && incoming.defaultCurrency) {
    defaultCurrency.value = incoming.defaultCurrency
  }
  /* 匯入的可能也有「手動新增N」，一起重排才不會撞號 */
  renumberManualRecords()
  runOcr()
  return { added: added.length, persons: nextPersons.length - before, skipped }
}

/** 匯入一個檔案；要對齊人物時會等使用者按確定或取消，取消回傳 null */
function importOne(file) {
  return new Promise((resolve, reject) => {
    ;(async () => {
      const incoming = await fromBackup(JSON.parse(await file.text()))
      const sourceName = importSource(file.name)
      const probe = resolvePersons(persons.value, incoming.persons)

      /* 有對不上的名字就先問使用者要對應到誰 */
      if (probe.needsDecision.length) {
        const decisions = {}
        probe.needsDecision.forEach((p) => (decisions[p.id] = 'new'))
        pendingImport.value = {
          incoming,
          decisions,
          needsDecision: probe.needsDecision,
          sourceName,
          resolve,
        }
        nextTick(() => alignDialogEl.value.showModal())
        return
      }

      resolve(applyImport(incoming, {}, sourceName))
    })().catch(reject)
  })
}

async function onImportFile(event) {
  const files = [...(event.target.files ?? [])]
  event.target.value = ''
  await importFiles(files)
}

/** 匯入一批檔案（「匯入」按鈕與 QR CODE 傳輸共用） */
async function importFiles(files) {
  if (!files.length) return

  importQueue.push(...files)
  if (importing) return
  importing = true

  const total = { files: 0, added: 0, persons: 0, skipped: 0, cancelled: 0, failed: [] }
  const sources = []
  try {
    while (importQueue.length) {
      const file = importQueue.shift()
      try {
        const one = await importOne(file)
        if (!one) {
          total.cancelled++
          continue
        }
        total.files++
        sources.push(importSource(file.name))
        total.added += one.added
        total.persons += one.persons
        total.skipped += one.skipped
      } catch (e) {
        total.failed.push(`${file.name}（${e?.message ?? e}）`)
      }
    }
  } finally {
    importing = false
  }

  if (!total.files && total.cancelled === 1 && !total.failed.length) {
    backupNotice.value = '已取消匯入'
    return
  }

  const bits = [
    total.files === 1
      ? `匯入完成（來源「${sources[0] || DEFAULT_SOURCE}」）`
      : `匯入完成：${total.files} 個檔案`,
    `新增 ${total.added} 筆記錄、${total.persons} 位人物`,
  ]
  if (total.skipped) bits.push(`略過 ${total.skipped} 筆已經有的`)
  if (total.cancelled) bits.push(`${total.cancelled} 個檔案取消`)
  if (total.failed.length) bits.push(`失敗：${total.failed.join('、')}`)
  backupNotice.value = bits.join('，')
}

/* ---------- 匯出圖片（原圖或壓縮後，一個檔一張圖、不打包） ---------- */
const imagesBusy = ref(false)

const payMb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`

/** 付錢人的名字（找不到人就用記錄裡存的名字） */
const payerName = (record) =>
  persons.value.find((p) => p.id === record.payerId)?.name ?? personNameSnapshot(record, persons.value) ?? ''

/** 這一筆在列表裡是第幾個（1 開始，檔名用） */
const recordIndexOf = (record) => records.value.findIndex((r) => r.id === record.id) + 1

/** 收集要匯出的圖片：主圖＋附加圖片，回傳 [{ name, blob }] */
async function collectExportImages(compress) {
  const used = new Set()
  const out = []
  let skippedRecords = 0
  let failed = 0

  for (const record of records.value) {
    const main = record.file ?? null
    const extras = (record.extraImages ?? []).map((img) => img.file).filter(Boolean)
    if (!main && !extras.length) {
      skippedRecords++
      continue
    }
    const pics = [
      ...(main ? [{ file: main, part: 1, originalName: record.fileName ?? main.name }] : []),
      ...extras.map((file, i) => ({ file, part: main ? i + 2 : i + 1, originalName: file?.name ?? '' })),
    ]

    for (const pic of pics) {
      try {
        let blob = pic.file
        if (compress) {
          /* 跟備份匯出用同一組參數：短邊至少 700px、目標壓到原本的 1/3 以下 */
          blob = (await compressImage(pic.file, { minShortSide: 700, targetRatio: 3 })) ?? pic.file
        }
        const name = uniqueExportName(
          imageExportName({
            index: recordIndexOf(record),
            payer: payerName(record),
            amount: record.amount,
            currency: record.currency,
            paidAtText: record.paidAtText,
            part: pic.part,
            type: blob.type,
            originalName: pic.originalName,
          }),
          used,
        )
        out.push({ name, blob })
      } catch {
        failed++
      }
    }
  }
  return { out, skippedRecords, failed }
}

/** 單檔下載（zip 最後手段用） */
function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

/**
 * 把一批圖片交給使用者（不用 zip）：
 *   1. 手機／平板 → 系統分享面板（iOS 可以一次「儲存 N 張影像」到照片）
 *   2. 電腦 → 選一個資料夾直接寫檔（File System Access API）
 *   3. 兩個都不支援 → 才打包成一個 zip 單檔下載
 */
async function deliverImages(entries, kind) {
  const files = entries.map((e) => new File([e.blob], e.name, { type: e.blob.type || 'image/jpeg' }))
  const total = files.reduce((sum, f) => sum + f.size, 0)

  if (useShareSheet() && typeof navigator.canShare === 'function' && navigator.canShare({ files })) {
    try {
      await navigator.share({ files, title: `付款記錄圖片（${files.length} 張）` })
      return `已開啟分享面板：${files.length} 張${kind}圖（${payMb(total)}）`
    } catch (e) {
      if (e?.name === 'AbortError') return '已取消'
      /* 分享面板失敗就往下試別的方法 */
    }
  }

  if (typeof window.showDirectoryPicker === 'function') {
    try {
      const dir = await window.showDirectoryPicker({ id: 'payments-images', mode: 'readwrite' })
      for (const item of entries) {
        const handle = await dir.getFileHandle(item.name, { create: true })
        const writable = await handle.createWritable()
        await writable.write(item.blob)
        await writable.close()
      }
      return `已寫進資料夾「${dir.name}」：${entries.length} 張${kind}圖（${payMb(total)}）`
    } catch (e) {
      if (e?.name === 'AbortError') return '已取消'
      /* 資料夾寫檔失敗就往下試 */
    }
  }

  const zip = zipStore(
    await Promise.all(
      entries.map(async (item) => ({ name: item.name, bytes: new Uint8Array(await item.blob.arrayBuffer()) })),
    ),
  )
  const zipName = `付款記錄-圖片-${kind}-${stamp()}.zip`
  downloadBlob(zip, zipName)
  return `這個瀏覽器不支援分享面板或資料夾寫檔，已改成打包成一個 zip：${zipName}`
}

/** 匯出圖片：compress = true 時用壓縮後的版本 */
async function exportImages(compress) {
  if (imagesBusy.value) return
  if (!records.value.length) {
    warn('還沒有記錄', '目前沒有任何付款記錄。')
    return
  }
  if (!records.value.some((r) => r.file || (r.extraImages ?? []).length)) {
    warn('沒有圖片可以匯出', '目前的記錄都沒有圖片（手動新增的記錄可以沒有圖片）。')
    return
  }

  imagesBusy.value = true
  backupNotice.value = compress ? '正在壓縮圖片，請稍等…' : '正在準備原圖…'
  try {
    const { out, skippedRecords, failed } = await collectExportImages(compress)
    if (!out.length) {
      backupNotice.value = '沒有圖片可以匯出。'
      return
    }
    const result = await deliverImages(out, compress ? '壓縮' : '原')
    const bits = [result]
    if (skippedRecords) bits.push(`有 ${skippedRecords} 筆沒有圖片，已跳過`)
    if (failed) bits.push(`有 ${failed} 張讀不到，已跳過`)
    backupNotice.value = bits.join('；')
  } catch (e) {
    backupNotice.value = `匯出圖片失敗：${e?.message ?? e}`
  } finally {
    imagesBusy.value = false
  }
}

/* ---------- QR CODE 傳輸（decimen 光學傳輸，整合在 src/components/DecimenPanel.vue） ---------- */
/*
 * 兩台裝置用「螢幕 + 鏡頭」傳備份，中間不需要網路：
 *   發送方：按「QR CODE 匯出」→ 我們把備份檔做好，直接交給面板裡 decimen 的檔案欄位，
 *           同一頁就開始播動畫 QR（以前是開新分頁，現在整塊介面就在 App 裡面）。
 *   接收方：按「QR CODE 匯入」→ 面板切到掃描畫面，收到檔案後面板會把檔案丟回來給我們匯入。
 *
 * 因為兩邊在同一個頁面、同一個 JS 環境，就不用再繞 Cache API 交接了。
 */
const qrBusy = ref(false)
const qrStatus = ref('')
const qrPanel = ref(null)
let qrOperation = 0

function cancelQrOperation() {
  qrOperation++
  qrBusy.value = false
  qrStatus.value = ''
}

/* 相機只在安全來源提供（https 或 localhost） */
const qrSecure = () => !!window.isSecureContext

const qrSecureWarn = () =>
  warn(
    '這個網址不能用 QR 傳輸',
    'QR 傳輸要用相機，瀏覽器只在 https 或 localhost 提供。' +
      `目前是 ${location.origin}，請改用 GitHub Pages 的 https 網址，或在電腦上用 localhost 測。`,
  )

/**
 * QR CODE 匯出：這台把畫面變成動畫 QR 給對方掃。
 * 先切到傳輸頁（使用者手勢當下就切過去），再去準備備份檔（圖片壓縮要時間）。
 */
function qrExport() {
  if (qrBusy.value) return
  if (!qrSecure()) return qrSecureWarn()
  if (!records.value.length) return warn('還沒有記錄', '目前沒有任何付款記錄可以傳。')

  /* 匯出前的必填檢查跟「匯出」一樣；有缺就停下來 */
  const bad = incompleteRecords()
  if (bad.length) {
    warnIncomplete(bad)
    return
  }

  const operation = ++qrOperation
  openQrPanel()
  qrBusy.value = true
  qrStatus.value = '正在準備備份檔（圖片多的話要等一下）…'
  ;(async () => {
    try {
      const file = await buildSheetsBackupFile(currentSheet.value ? [currentSheet.value] : [])
      if (operation !== qrOperation || view.value !== 'decimen') return
      await qrPanel.value?.sendFile(file)
      if (operation !== qrOperation || view.value !== 'decimen') return
      qrStatus.value =
        `已把「${file.name}」（${(file.size / 1048576).toFixed(1)} MB）交給 QR 畫面：` +
        '請把這台手機亮度調到最亮、兩台都拿穩，讓對方掃這個畫面。'
    } catch (e) {
      if (operation === qrOperation) qrStatus.value = `準備備份檔失敗：${e?.message ?? e}`
    } finally {
      if (operation === qrOperation) qrBusy.value = false
    }
  })()
}

/** QR CODE 匯入：切到傳輸頁的掃描畫面；面板收到檔案後會自己把檔案交回來（見 onQrReceived） */
async function qrImport() {
  if (!qrSecure()) return qrSecureWarn()
  const operation = ++qrOperation
  openQrPanel()
  try {
    await qrPanel.value?.receive()
    if (operation !== qrOperation || view.value !== 'decimen') return
    qrStatus.value = '掃描中：把鏡頭對準對方手機上的 QR 動畫（距離 15～30 公分）'
  } catch (e) {
    if (operation === qrOperation) qrStatus.value = `開啟掃描畫面失敗：${e?.message ?? e}`
  }
}

function refreshQrPanel(mode) {
  cancelQrOperation()
  if (mode === 'send') qrExport()
  else qrImport()
}

/** 面板收到本程式的備份：離開傳輸頁並匯入 */
async function onQrReceived(file) {
  qrStatus.value = `已收到「${file.name}」，開始匯入…`
  closeQrPanel()
  try {
    await importFiles([file])
    qrStatus.value = backupNotice.value || '已收到並匯入完成'
  } catch (e) {
    qrStatus.value = `匯入失敗：${e?.message ?? e}`
  }
}

/** 面板收到不是本程式格式的檔案：留在傳輸頁讓使用者自己分享／儲存，只更新一下說明 */
function onQrForeign(file) {
  qrStatus.value = `收到「${file.name}」——不是本程式的備份檔，請用畫面中的「分享／儲存」帶走。`
}

const alignDialogEl = ref(null)
const pendingImport = ref(null)
function confirmAlign() {
  const { incoming, decisions, sourceName, resolve } = pendingImport.value
  const result = applyImport(incoming, decisions, sourceName)
  alignDialogEl.value.close()
  pendingImport.value = null
  resolve?.(result)
}

function cancelAlign() {
  /* 關掉對話框就會走 onAlignDialogClose，那裡會把這一個檔案算成取消 */
  alignDialogEl.value.close()
}

/** 不管是按取消還是按 Esc 關掉，都要讓前面那個檔案結束，才不會卡住後面的匯入 */
function onAlignDialogClose() {
  const pending = pendingImport.value
  pendingImport.value = null
  pending?.resolve?.(null)
}

/* ---------- 本機儲存（IndexedDB）：刷新、關掉瀏覽器都不會不見 ---------- */
/* 這三個只追蹤「目前分頁」：切換分頁時會重新建立，才不會誤刪別的分頁 */
const savedSigs = new Map()
let savedRecordIds = new Set()
let savedPersonIds = new Set()

function serializeRecord(r) {
  return {
    id: r.id,
    seq: r.seq,
    createdAt: r.createdAt ?? 0,
    source: r.source || DEFAULT_SOURCE,
    fileName: r.fileName,
    fileTime: r.fileTime,
    fileTimeSource: r.fileTimeSource,
    hash: r.hash,
    ocrStatus: r.ocrStatus,
    /* 使用者改過這筆：美麗卡片模式不再顯示「已辨識／未辨識」 */
    userEdited: !!r.userEdited,
    ocrProgress: r.ocrProgress,
    ocrText: r.ocrText,
    ocrError: r.ocrError,
    amounts: (r.amounts ?? []).map((a) => ({ ...a })),
    currency: r.currency,
    currencyLocked: r.currencyLocked,
    amount: r.amount,
    paidAtText: r.paidAtText,
    paidAtManual: r.paidAtManual,
    locked: !!r.locked,
    amountChooserOff: !!r.amountChooserOff,
    /* 匯出前檢查：這筆要不要檢查（預設要） */
    checkExport: r.checkExport !== false,
    /* 附加圖片只存「是哪一張」的資料，bytes 由 persist() 補上 */
    extraImages: (r.extraImages ?? []).map((img) => ({
      id: img.id,
      fileName: img.fileName ?? '',
      hash: img.hash ?? '',
      fileTime: img.fileTime ?? 0,
      fileTimeSource: img.fileTimeSource ?? 'file',
      marks: normalizeMarks(img.marks).map((m) => ({ ...m })),
    })),
    /* 看圖標記（主要圖片的）：跟著記錄一起存 */
    marks: normalizeMarks(r.marks).map((m) => ({ ...m })),
    /* 受益人金額分配：跟著記錄一起存 */
    splits: normalizeSplits(r.splits).map((s) => ({ ...s, beneficiaryIds: [...s.beneficiaryIds] })),
    /* 未完成的分配草稿（關掉分配頁面時保留，主頁付款金額旁顯示「未完成」） */
    splitDraft: normalizeSplitDraftRows(r.splitDraft).map((s) => ({
      ...s,
      beneficiaryIds: [...s.beneficiaryIds],
    })),
    /* 分配頁移除關聯列後，已取消同步的標記 id（要跟著記錄存檔） */
    ...(r.unlinkedBillMarks?.length
      ? { unlinkedBillMarks: [...new Set(r.unlinkedBillMarks.map((id) => String(id)))] }
      : {}),
    /* 按「全選」後開分配頁保持空白的意圖（要跟著記錄存檔） */
    ...(r.allBeneficiariesSelected ? { allBeneficiariesSelected: true } : {}),
    payerId: r.payerId,
    beneficiaryIds: [...r.beneficiaryIds],
    /* 人物名字的快照：人物不見時才有辦法把他補回來（見 lib/persons.js） */
    personNames: personNameSnapshot(r, persons.value),
    note: r.note,
  }
}

/* 圖片本身不進比對字串，避免每次打字都重寫 blob */
const signature = (plain) => JSON.stringify(plain)

/* 這幾筆的圖片讀不到（Safari 舊資料損毀），只是記錄起來通知使用者 */
const brokenImageNames = ref([])

/* 存圖片 bytes 而不是 Blob，見 image.js 的說明 */
const IMAGE_STORE_VERSION = 2

/** 把 Vue 的 Proxy 轉成純資料，才存得進 IndexedDB（Proxy 不能結構化複製） */
const plainCopy = (value) => JSON.parse(JSON.stringify(value ?? null))

async function persist() {
  try {
    const sheetId = currentSheetId.value
    const alive = new Set()
    const broken = []
    for (const r of records.value) {
      alive.add(r.id)
      const plain = { ...serializeRecord(r), sheetId: r.sheetId || sheetId }
      const sig = signature(plain)
      if (savedSigs.get(r.id) === sig) continue

      if (r.file || r.extraImages?.length) {
        try {
          if (r.file) Object.assign(plain, await fileToStored(r.file))
          /* 附加圖片的 bytes 也要一起存（附加圖片讀不到就整筆先不覆蓋） */
          plain.extraImages = []
          for (const img of r.extraImages ?? []) {
            plain.extraImages.push({
              id: img.id,
              fileName: img.fileName ?? '',
              hash: img.hash ?? '',
              fileTime: img.fileTime ?? 0,
              fileTimeSource: img.fileTimeSource ?? 'file',
              marks: normalizeMarks(img.marks).map((m) => ({ ...m })),
              ...(await fileToStored(img.file)),
            })
          }
        } catch {
          /* 讀不到就不要覆蓋原本那筆，免得把僅有的資料也弄掉 */
          broken.push(r.fileName)
          savedSigs.set(r.id, sig)
          continue
        }
      }
      await put('records', plain)
      savedSigs.set(r.id, sig)
    }
    brokenImageNames.value = broken
    /*
     * 刪掉「這個分頁」已經不在清單裡的記錄。
     * 一定要用 savedRecordIds（而不是 savedSigs 的 key）判斷：切換分頁時
     * savedSigs 會清掉，不然會誤刪到別的分頁。
     */
    for (const id of [...savedRecordIds]) {
      if (alive.has(id)) continue
      await del('records', id)
      savedRecordIds.delete(id)
    }
    for (const id of alive) savedRecordIds.add(id)

    /*
     * 人物：只動目前分頁的。
     * 以前是 clear('persons') 再全部重寫，多了分頁之後那樣會把別的分頁清掉。
     */
    const personAlive = new Set()
    for (const p of persons.value) {
      personAlive.add(p.id)
      await put('persons', {
        id: p.id,
        sheetId: p.sheetId || sheetId,
        name: p.name,
        isSelf: p.isSelf,
        aliases: [...(p.aliases ?? [])],
      })
    }
    for (const id of [...savedPersonIds]) {
      if (personAlive.has(id)) continue
      await del('persons', id)
      savedPersonIds.delete(id)
    }
    for (const id of personAlive) savedPersonIds.add(id)

    /* 目前分頁：記下來，重新整理才會停在同一個分頁 */
    await put('settings', { id: 'currentSheet', value: currentSheetId.value })
    if (currentSheet.value) {
      await put('sheets', {
        id: currentSheet.value.id,
        name: currentSheet.value.name,
        seq: currentSheet.value.seq ?? 0,
        createdAt: currentSheet.value.createdAt ?? 0,
      })
    }
    await put('settings', { id: 'defaultCurrency', value: defaultCurrency.value })
    await put('settings', { id: 'manualCounter', value: manualCounter })
    await put('settings', { id: 'noteCategories', value: noteCategories.value.map((c) => ({ ...c })) })
    /* 貼上的分享連結：使用者沒改就一直留著，重置也保留（見 resetAll） */
    await put('settings', { id: 'shareLinkText', value: linkInput.value })
    /* 匯出前要不要先檢查必填欄位 */
    await put('settings', { id: 'checkBeforeExport', value: checkBeforeExport.value })
    await put('settings', { id: 'cardMode', value: cardMode.value })
    /*
     * 要檢查哪些欄位。Vue 的 ref 內容是 Proxy，IndexedDB 不能直接存（會丟
     * DataCloneError），所以要轉成純物件再寫進去。
     */
    await put('settings', { id: 'exportRules', value: plainCopy(exportRules.value) })
    /* 外觀：鎖定框線、選取外框與「還沒填完」的外框顏色 */
    await put('settings', { id: 'lockColor', value: lockColor.value })
    await put('settings', { id: 'pickColor', value: pickColor.value })
    await put('settings', { id: 'needColor', value: needColor.value })
    /* 看圖標記的預設外觀（透明度 1–100、底色、文字顏色） */
    await put('settings', {
      id: 'markDefaults',
      value: {
        opacity: markDefaultOpacity.value,
        color: markDefaultColor.value,
        textColor: markDefaultTextColor.value,
      },
    })
    /* 暫停圖片 OCR：勾選期間上傳的圖不辨識（直接標成已跳過） */
    await put('settings', { id: 'pauseOcr', value: pauseOcr.value })
    storageError.value = ''
  } catch (e) {
    storageError.value = `資料無法存到本機：${e?.message ?? e}`
  }
}

let saveTimer
watch(
  [
    records,
    persons,
    defaultCurrency,
    noteCategories,
    linkInput,
    checkBeforeExport,
    cardMode,
    exportRules,
    lockColor,
    pickColor,
    needColor,
    markDefaultOpacity,
    markDefaultColor,
    markDefaultTextColor,
    pauseOcr,
  ],
  () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(persist, 300)
  },
  { deep: true },
)

/*
 * 手機版：往下滑到「幣別／新增／貼上／上傳」那一列離開畫面時，把記錄清單的左右內距
 * 收掉（記錄框擴到卡片的內緣），這樣同一個方向只會看到卡片框＋記錄框，不會覺得
 * 框線很多層；那一列又滑回來就還原。只動左右，卡片自己的框與上下內距都不變，
 * 桌機（>560px）完全不受影響。
 */
const payBarEl = ref(null)
const recFlush = ref(false)
let payBarObserver = null

function watchPayBar() {
  payBarObserver?.disconnect()
  recFlush.value = false
  const bar = payBarEl.value
  if (!bar || typeof IntersectionObserver !== 'function') return
  payBarObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1]
      const mobile = window.matchMedia?.('(max-width: 560px)').matches
      /* 只有「整列滑到畫面上面去」才算，還看得到一點點就還原 */
      recFlush.value = !!mobile && !entry.isIntersecting && entry.boundingClientRect.bottom <= 0
    },
    { threshold: 0 },
  )
  payBarObserver.observe(bar)
}

/* 設定頁開著時記錄卡片不在 DOM 裡，回到主畫面要重新掛一次 */
watch(view, async () => {
  await nextTick()
  watchPayBar()
})

/* ---------- 分頁：讀取、切換、新增／改名／刪除／合併 ---------- */

/** 讀出分頁清單：至少一個；舊資料（還沒有分頁的年代）全部歸到第一個分頁 */
async function loadSheets(sheetRows, recs, ps, settings) {
  let list = sortSheets(
    (sheetRows ?? []).map((s) => ({
      id: s.id,
      name: cleanSheetName(s.name),
      seq: Number(s.seq) || 0,
      createdAt: s.createdAt ?? 0,
    })),
  )
  if (!list.length) {
    const first = makeSheet(DEFAULT_SHEET_NAME, 1)
    await put('sheets', { ...first })
    list = [first]
  }
  const fallback = list[0].id
  /* 還沒有 sheetId 的舊資料一律算第一個分頁，順手補寫回資料庫（只做一次） */
  for (const row of recs) {
    if (row.sheetId) continue
    row.sheetId = fallback
    await put('records', row)
  }
  for (const row of ps) {
    if (row.sheetId) continue
    row.sheetId = fallback
    await put('persons', row)
  }
  sheets.value = list
  const saved = settings.find((s) => s.id === 'currentSheet')?.value
  currentSheetId.value = list.some((s) => s.id === saved) ? saved : fallback
}

/** 把某個分頁的資料裝進 records／persons（只裝目前分頁的） */
function applySheetData(recs, ps) {
  const id = currentSheetId.value
  persons.value = ps
    .filter((p) => sheetOf(p, id) === id)
    .map((p) => ({
      id: p.id,
      sheetId: p.sheetId || id,
      name: p.name,
      isSelf: !!p.isSelf,
      aliases: p.aliases ?? [],
    }))
  records.value = recs
    .filter((r) => sheetOf(r, id) === id)
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
    .map((r) => {
      const file = storedToFile(r)
      const extraImages = (r.extraImages ?? [])
        .map((img) => {
          const extraFile = storedToFile({ ...img, fileName: `${r.fileName}-${img.id}` })
          return extraFile
            ? {
                ...img,
                marks: normalizeMarks(img.marks),
                file: extraFile,
                url: URL.createObjectURL(extraFile),
              }
            : null
        })
        .filter(Boolean)
      return {
        ...r,
        sheetId: r.sheetId || id,
        file,
        url: file ? URL.createObjectURL(file) : '',
        extraImages,
        marks: normalizeMarks(r.marks),
        splits: normalizeSplits(r.splits),
        splitDraft: normalizeSplitDraftRows(r.splitDraft),
        unlinkedBillMarks: Array.isArray(r.unlinkedBillMarks)
          ? [...new Set(r.unlinkedBillMarks.map((id) => String(id)))]
          : [],
        allBeneficiariesSelected: !!r.allBeneficiariesSelected,
        ocrStatus: r.ocrStatus === 'running' ? 'pending' : r.ocrStatus,
      }
    })
  seqCounter = records.value.reduce((max, r) => Math.max(max, r.seq ?? 0), 0)
  /*
   * 記錄指到的人物不見了（匯入對不到、資料寫到一半中斷…）就自動補回來，
   * 名字用記錄裡存的快照。補不回來的（舊資料沒有名字）只提示，不亂補。
   */
  const healed = restoreMissingPersons(persons.value, records.value)
  if (healed.restored.length) persons.value = healed.persons
  const stillMissing = records.value.filter((r) => missingPersonIds(persons.value, r).length)
  const personNotices = []
  if (healed.restored.length) {
    personNotices.push(
      `已自動補回 ${healed.restored.length} 位人物：${healed.restored.map((p) => p.name).join('、')}`,
    )
  }
  if (stillMissing.length) {
    personNotices.push(
      `${stillMissing.length} 筆記錄的付錢人或受益人不在人物清單裡，` +
        '而且沒有留下名字可以補回來，請在那幾筆記錄上重新選擇。',
    )
  }
  if (personNotices.length) actionNotice.value = personNotices.join('\n')
  /* 手動新增的編號：照建立順序重排一次（刪過的話號碼會補回來） */
  renumberManualRecords()
  /* 換分頁等於換一批資料：追蹤用的三個集合要重新建立（不然會誤刪別的分頁） */
  savedSigs.clear()
  records.value.forEach((r) => savedSigs.set(r.id, signature(serializeRecord(r))))
  savedRecordIds = new Set(records.value.map((r) => r.id))
  savedPersonIds = new Set(persons.value.map((p) => p.id))
}

async function reloadSheetData() {
  const [recs, ps] = await Promise.all([getAll('records'), getAll('persons')])
  applySheetData(recs, ps)
}

/** 切換分頁：先把目前分頁存起來，再換過去 */
async function switchSheet(id) {
  if (!id || id === currentSheetId.value) return
  await persist()
  editingCardId.value = ''
  for (const r of records.value) revoke(r.url)
  currentSheetId.value = id
  await reloadSheetData()
  await put('settings', { id: 'currentSheet', value: id })
}

async function addSheet() {
  const input = await askText({
    title: '新增分頁',
    text: '新分頁是空白的：人物與付款記錄都從頭開始。其他設定（顏色、匯出檢查規則、備注分類…）是所有分頁共用的。',
    value: uniqueSheetName(sheets.value, '新分頁'),
    placeholder: '分頁名稱',
  })
  if (input === null) return
  const sheet = makeSheet(uniqueSheetName(sheets.value, input), nextSheetSeq(sheets.value))
  sheets.value = sortSheets([...sheets.value, sheet])
  await put('sheets', { ...sheet })
  await switchSheet(sheet.id)
}

async function renameSheet(sheet) {
  const input = await askText({
    title: `重新命名分頁「${sheet.name}」`,
    text: '只改分頁名稱，裡面的記錄與人物都不會動。',
    value: sheet.name,
    placeholder: '分頁名稱',
  })
  if (input === null) return
  const next = cleanSheetName(input, sheet.name)
  const clash = sheets.value.some((s) => s.id !== sheet.id && s.name === next)
  sheet.name = clash ? uniqueSheetName(sheets.value.filter((s) => s.id !== sheet.id), next) : next
  await put('sheets', { id: sheet.id, name: sheet.name, seq: sheet.seq ?? 0, createdAt: sheet.createdAt ?? 0 })
}

async function removeSheet(sheet) {
  if (sheets.value.length <= 1) {
    await warn('不能刪這個分頁', '至少要留一個分頁。')
    return
  }
  await persist()
  const [recs, ps] = await Promise.all([getAll('records'), getAll('persons')])
  const mine = recs.filter((r) => sheetOf(r, sheet.id) === sheet.id)
  const ok = await askConfirm({
    title: `刪除分頁「${sheet.name}」？`,
    text: `這個分頁裡的 ${mine.length} 筆付款記錄、人物與圖片都會一起刪掉，無法復原。`,
    confirmText: '刪除',
    icon: 'warning',
  })
  if (!ok) return

  for (const r of mine) await del('records', r.id)
  for (const p of ps) if (sheetOf(p, sheet.id) === sheet.id) await del('persons', p.id)
  await del('sheets', sheet.id)
  sheets.value = sheets.value.filter((s) => s.id !== sheet.id)

  if (currentSheetId.value === sheet.id) {
    for (const r of records.value) revoke(r.url)
    currentSheetId.value = sheets.value[0].id
    savedSigs.clear()
    savedRecordIds = new Set()
    savedPersonIds = new Set()
    await reloadSheetData()
    await put('settings', { id: 'currentSheet', value: currentSheetId.value })
  }
}

/** 把一個分頁合併進「目前分頁」：走跟匯入完全同一條路（含人物對齊） */
async function mergeSheet(sheet) {
  if (sheet.id === currentSheetId.value) {
    await warn('這已經是目前的分頁', '請先切到要合併過去的目標分頁，再回來按合併。')
    return
  }
  const target = currentSheet.value
  const ok = await askConfirm({
    title: `把「${sheet.name}」合併進「${target?.name ?? ''}」？`,
    text: '兩邊的人物同名時會問你要用同一個人還是分開；記錄會全部帶過去，合併完原本的分頁會被刪除。',
    confirmText: '合併',
    icon: 'question',
  })
  if (!ok) return

  const [recs, ps] = await Promise.all([getAll('records'), getAll('persons')])
  const incoming = {
    persons: ps
      .filter((p) => sheetOf(p, sheet.id) === sheet.id)
      .map((p) => ({ id: p.id, name: p.name, isSelf: !!p.isSelf, aliases: [...(p.aliases ?? [])] })),
    records: recs
      .filter((r) => sheetOf(r, sheet.id) === sheet.id)
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      .map((r) => ({
        ...r,
        file: storedToFile(r),
        extraImages: (r.extraImages ?? [])
          .map((img) => {
            const f = storedToFile({ ...img, fileName: `${r.fileName}-${img.id}` })
            return f ? { ...img, file: f } : null
          })
          .filter(Boolean),
      })),
    defaultCurrency: '',
    sheetNames: [sheet.name],
  }

  const sourceName = sheet.name
  const probe = resolvePersons(persons.value, incoming.persons)
  let result = null
  if (probe.needsDecision.length) {
    const decisions = {}
    probe.needsDecision.forEach((p) => (decisions[p.id] = 'new'))
    result = await new Promise((resolve) => {
      pendingImport.value = {
        incoming,
        decisions,
        needsDecision: probe.needsDecision,
        sourceName,
        resolve,
      }
      nextTick(() => alignDialogEl.value.showModal())
    })
    if (!result) return
  } else {
    result = applyImport(incoming, {}, sourceName)
  }
  await finishSheetMerge(sheet)
  backupNotice.value = `已把「${sheet.name}」合併進來：新增 ${result.added} 筆記錄、${result.persons} 位人物（略過 ${result.skipped} 筆重複的）`
}

/** 合併完成後把來源分頁與它剩下的資料刪掉 */
async function finishSheetMerge(sheet) {
  if (sheet.id === currentSheetId.value) return
  await persist()
  const [recs, ps] = await Promise.all([getAll('records'), getAll('persons')])
  for (const r of recs) if (sheetOf(r, sheet.id) === sheet.id) await del('records', r.id)
  for (const p of ps) if (sheetOf(p, sheet.id) === sheet.id) await del('persons', p.id)
  await del('sheets', sheet.id)
  sheets.value = sheets.value.filter((s) => s.id !== sheet.id)
}

/**
 * 把指定的分頁打包成一個備份檔。
 * 目前分頁直接用記憶體裡的資料（可能剛改完、還沒寫進資料庫）；
 * 其他分頁則從資料庫讀出來、把圖片的 bytes 還原成檔案。
 */
async function buildSheetsBackupFile(sheetList) {
  unreadableImages.length = 0
  const others = sheetList.filter((s) => s.id !== currentSheetId.value)
  let allRecs = []
  let allPersons = []
  if (others.length) {
    ;[allRecs, allPersons] = await Promise.all([getAll('records'), getAll('persons')])
  }
  const payloadSheets = sheetList.map((sheet) => {
    if (sheet.id === currentSheetId.value) {
      return {
        name: sheet.name,
        defaultCurrency: defaultCurrency.value,
        persons: persons.value,
        records: records.value,
      }
    }
    return {
      name: sheet.name,
      defaultCurrency: defaultCurrency.value,
      persons: allPersons
        .filter((p) => sheetOf(p, sheet.id) === sheet.id)
        .map((p) => ({ id: p.id, name: p.name, isSelf: !!p.isSelf, aliases: [...(p.aliases ?? [])] })),
      records: allRecs
        .filter((r) => sheetOf(r, sheet.id) === sheet.id)
        .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
        .map((r) => ({
          ...r,
          file: storedToFile(r),
          extraImages: (r.extraImages ?? [])
            .map((img) => {
              const f = storedToFile({ ...img, fileName: `${r.fileName}-${img.id}` })
              return f ? { ...img, file: f } : null
            })
            .filter(Boolean),
        })),
    }
  })
  const payload = await toBackup(payloadSheets, encodeForExport)
  const multi = sheets.value.length > 1
  const name = [
    '付款記錄',
    multi && sheetList.length === 1 ? safeFileNamePart(sheetList[0]?.name) : '',
    multi && sheetList.length > 1 ? `${sheetList.length}個分頁` : '',
    safeFileNamePart(selfPerson.value?.name),
    stamp(),
  ]
    .filter(Boolean)
    .join('-')
  return new File([JSON.stringify(payload)], `${name}.json`, { type: 'application/json' })
}

/** 匯出指定的分頁（設定頁的分頁管理用） */
async function exportSheet(sheet) {
  try {
    if (!(await exportAllowed())) return
    const file = await buildSheetsBackupFile([sheet])
    await handOverFile(file, `已匯出分頁「${sheet.name}」`)
  } catch (e) {
    warn('匯出失敗', String(e?.message ?? e))
  }
}

/** 匯出全部分頁 */
async function exportAllSheets() {
  try {
    if (!(await exportAllowed())) return
    const file = await buildSheetsBackupFile(sheets.value)
    await handOverFile(file, `已匯出全部 ${sheets.value.length} 個分頁`)
  } catch (e) {
    warn('匯出失敗', String(e?.message ?? e))
  }
}

onMounted(async () => {
  /* 任何子頁面／彈窗打開時背景都不能滑動（全域 scroll lock） */
  initScrollLock()
  /*
   * 重新整理時人可能停在設定頁，歷史記錄裡就留著那個記號；
   * 先清掉才不會發生「按返回卻沒有反應」。
   */
  try {
    if (history.state) history.replaceState(null, '')
    /* 捲動由我們自己控制（見 resetScroll），不要讓瀏覽器還原到舊位置 */
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
  } catch {
    /* 不能操作歷史記錄就算了 */
  }
  /* 直接按 Ctrl+V 也能貼上圖片 */
  document.addEventListener('paste', onPaste)
  /* 連點兩下不要放大畫面、雙指也不要縮放（見 onTouchMove 的說明） */
  document.addEventListener('touchstart', onTouchStart, { passive: true })
  document.addEventListener('touchmove', onTouchMove, { passive: false })
  document.addEventListener('touchend', onTouchEnd, { passive: false })
  /* 手機的返回手勢／返回鍵：設定頁要能退回主畫面（見 onPopState） */
  window.addEventListener('popstate', onPopState)
  /* 點空白的地方＝取消選取那一筆（記錄、表格列與對話框裡的點擊不算） */
  document.addEventListener('click', onPageClick)
  /* 程式出錯時顯示出來（不然畫面會像「卡住」，要 F5 才知道） */
  window.addEventListener('app-error', onAppError)
  /* 先開背景載入 OCR 引擎，第一次上傳就不用等 */
  preloadOcr()

  if (pasteDiagOn) {
    pasteDiag.value.api = `navigator.clipboard：${navigator.clipboard ? '有' : '沒有'}／read：${
      typeof navigator.clipboard?.read === 'function' ? '有' : '沒有'
    }／write：${typeof navigator.clipboard?.write === 'function' ? '有' : '沒有'}`
  }

  try {
    const [recs, ps, settings, sheetRows] = await Promise.all([
      getAll('records'),
      getAll('persons'),
      getAll('settings'),
      getAll('sheets'),
    ])
    await loadSheets(sheetRows, recs, ps, settings)
    applySheetData(recs, ps)
    defaultCurrency.value = settings.find((s) => s.id === 'defaultCurrency')?.value ?? ''
    /* 備注分類：第一次用給預設清單，之後以存下來的為準 */
    const savedNotes = settings.find((s) => s.id === 'noteCategories')?.value
    if (Array.isArray(savedNotes)) noteCategories.value = normalizeNoteCategories(savedNotes)
    /* 上次貼上的分享連結：使用者沒改就一直在（重置也不會清掉） */
    linkInput.value = settings.find((s) => s.id === 'shareLinkText')?.value ?? ''
    /* 匯出前檢查：預設要檢查（舊資料沒有這個設定時也是要檢查） */
    checkBeforeExport.value = settings.find((s) => s.id === 'checkBeforeExport')?.value !== false
    cardMode.value = settings.find((s) => s.id === 'cardMode')?.value === true
    editingCardId.value = ''
    /* 要檢查哪些欄位：舊資料沒有就用預設規則 */
    exportRules.value = normalizeRules(settings.find((s) => s.id === 'exportRules')?.value)
    /* 外觀顏色：存壞了或沒存過就回到預設色 */
    lockColor.value = normalizeHex(settings.find((s) => s.id === 'lockColor')?.value) || DEFAULT_LOCK_COLOR
    pickColor.value = normalizeHex(settings.find((s) => s.id === 'pickColor')?.value) || DEFAULT_PICK_COLOR
    needColor.value = normalizeHex(settings.find((s) => s.id === 'needColor')?.value) || DEFAULT_NEED_COLOR
    /* 看圖標記預設外觀（沒存過就是 55%、紅底、白字） */
    const savedMarkDefaults = normalizeMarkDefaults(settings.find((s) => s.id === 'markDefaults')?.value)
    markDefaultOpacity.value = savedMarkDefaults.opacity
    markDefaultColor.value = savedMarkDefaults.color
    markDefaultTextColor.value = savedMarkDefaults.textColor
    /* 暫停圖片 OCR（預設關閉） */
    pauseOcr.value = settings.find((s) => s.id === 'pauseOcr')?.value === true
    const links = settings.find((s) => s.id === 'appliedShareLinks')?.value
    appliedLinks = Array.isArray(links) ? links : []
    /* 讀完本機資料才處理分享連結，才知道哪些人物已經有了 */
    applyShareParams()

    /* 舊版把 File 直接存進 IndexedDB，Safari 會讀不回來：全部改存 bytes 一次 */
    const storeVersion = settings.find((s) => s.id === 'imageStore')?.value ?? 1
    if (storeVersion < IMAGE_STORE_VERSION) {
      savedSigs.clear()
      await persist()
      await put('settings', { id: 'imageStore', value: IMAGE_STORE_VERSION })
      if (brokenImageNames.value.length) {
        actionNotice.value = `有 ${brokenImageNames.value.length} 張圖片的資料已經損毀、讀不到：${brokenImageNames.value
          .slice(0, 5)
          .join('、')}${brokenImageNames.value.length > 5 ? '…' : ''}\n這幾筆記錄的其他資料都在，但圖片請重新上傳。`
      }
    }
  } catch (e) {
    storageError.value = `讀不到本機資料：${e?.message ?? e}`
  }
  await nextTick()
  watchPayBar()
  runOcr()
})

onUnmounted(() => {
  payBarObserver?.disconnect()
  document.removeEventListener('paste', onPaste)
  document.removeEventListener('touchstart', onTouchStart)
  document.removeEventListener('touchmove', onTouchMove)
  document.removeEventListener('touchend', onTouchEnd)
  window.removeEventListener('popstate', onPopState)
  document.removeEventListener('click', onPageClick)
  clearInterval(nowTimer)
  window.removeEventListener('app-error', onAppError)
  stopScrollLock()
})
</script>

<template>
  <div class="page" :class="{ 'is-hidden': view === 'decimen' }">
    <!-- ================= 設定頁 ================= -->
    <div v-if="view === 'settings'" class="view-settings" @click="toggleHint">
      <header class="head head-settings">
        <div class="head-text">
          <h1>設定</h1>
          <p class="hint">分類管理、顏色、更新、資料統計與版本資訊。</p>
        </div>
        <div class="head-btns">
          <!-- 手機版做成 iOS 那樣的「‹ 主頁」（這一條會固定在畫面最上面，往下捲也不會消失） -->
          <button class="btn back-btn" @click="closeSettings">
            <svg
              class="back-chevron only-rwd"
              viewBox="0 0 24 24"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              stroke-width="2.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M15 5l-7 7 7 7" />
            </svg>
            <span class="full-label">返回</span><span class="short-label">主頁</span>
          </button>
        </div>
      </header>

      <!-- 分頁管理：每個分頁有自己的人物與付款記錄（其他設定共用） -->
      <section class="card">
        <details class="fold">
          <summary>
            <span class="fold-title">分頁管理</span>
            <span class="count">{{ sheets.length }}</span>
          </summary>
          <div class="fold-body">
            <p class="hint">
              一個分頁＝一組<strong>人物＋付款記錄</strong>。切換分頁只會換這兩樣，
              顏色、匯出檢查規則、備注分類、預設幣別這些設定是<strong>所有分頁共用</strong>的。
              分頁只能在這裡切換；主畫面只會顯示目前分頁的資料。
            </p>

            <div class="sheet-list">
              <div
                v-for="s in sheets"
                :key="s.id"
                class="sheet-row"
                :class="{ on: s.id === currentSheetId }"
              >
                <button
                  type="button"
                  class="sheet-pick"
                  :title="s.id === currentSheetId ? '目前的分頁' : `切換到「${s.name}」`"
                  @click="switchSheet(s.id)"
                >
                  <span class="sheet-name">{{ s.name }}</span>
                  <span v-if="s.id === currentSheetId" class="sheet-now">目前</span>
                </button>
                <div class="sheet-actions">
                  <button type="button" class="btn btn-icon" @click="renameSheet(s)">改名</button>
                  <button type="button" class="btn btn-icon" @click="exportSheet(s)">匯出</button>
                  <button
                    type="button"
                    class="btn btn-icon"
                    :class="{ 'is-busy': s.id === currentSheetId }"
                    :aria-disabled="s.id === currentSheetId"
                    :title="s.id === currentSheetId ? '請先切到要合併過去的分頁' : '合併進目前的分頁'"
                    @click="mergeSheet(s)"
                  >
                    合併
                  </button>
                  <button
                    type="button"
                    class="btn btn-icon btn-danger"
                    :class="{ 'is-busy': sheets.length <= 1 }"
                    :aria-disabled="sheets.length <= 1"
                    @click="removeSheet(s)"
                  >
                    刪除
                  </button>
                </div>
              </div>
            </div>

            <div class="head-actions">
              <button class="btn" @click="addSheet">新增分頁</button>
              <button class="btn" @click="exportAllSheets">匯出全部分頁</button>
              <button class="btn" @click="importInputEl.click()">匯入備份</button>
            </div>
            <p class="hint">
              「匯出全部分頁」會把每個分頁都放進同一個備份檔；「匯入備份」跟主畫面的「匯入」一樣，
              會把檔案裡的資料<strong>全部併進目前的分頁</strong>（不會自動分成好幾個分頁）。
            </p>
          </div>
        </details>
      </section>

      <!-- 分類管理：平常收起來，按標題才展開 -->
      <section class="card">
        <details class="fold">
          <summary>
            <span class="fold-title">備注分類管理</span>
            <span class="count">{{ noteCategories.length }}</span>
          </summary>
          <div class="fold-body">
            <p class="hint">
              這些是備注欄位右邊圖示按下去會出現的常用分類。點名稱可以改名，箭頭調整順序。
            </p>

            <div class="cat-add">
              <input
                v-model="newCategory"
                class="input"
                placeholder="輸入新的分類名稱…"
                @keyup.enter="addCategoryFromInput"
              />
              <button
                class="btn btn-primary"
                :class="{ 'is-busy': !newCategory.trim() }"
                :aria-disabled="!newCategory.trim()"
                @click="addCategoryFromInput"
              >
                新增
              </button>
            </div>

            <p v-if="!noteCategories.length" class="empty">還沒有任何分類，先在上面輸入一個。</p>

            <ul v-else class="cat-list">
              <li v-for="(c, i) in noteCategories" :key="`${c.text}-${i}`" class="cat">
                <button type="button" class="cat-name" title="點一下改名" @click="renameCategory(c.text)">
                  {{ c.text }}
                </button>
                <span v-if="c.link" class="tag">連結</span>
                <span class="spacer" />
                <button
                  class="btn btn-icon"
                  :class="{ 'is-busy': i === 0 }"
                  :aria-disabled="i === 0"
                  title="往上移"
                  @click="moveCategory(i, -1)"
                >
                  ↑
                </button>
                <button
                  class="btn btn-icon"
                  :class="{ 'is-busy': i === noteCategories.length - 1 }"
                  :aria-disabled="i === noteCategories.length - 1"
                  title="往下移"
                  @click="moveCategory(i, 1)"
                >
                  ↓
                </button>
                <button class="btn btn-icon btn-danger" title="刪除" @click="deleteCategory(c.text)">
                  刪除
                </button>
              </li>
            </ul>
          </div>
        </details>
      </section>

      <section class="card">
        <div class="card-head card-head-inline">
          <h2>分享連結</h2>
        </div>
        <p class="hint">
          貼上分享連結可以把人物、預設幣別與備注分類一次帶進來（例如
          <code>?persons=Vincent,Ben&amp;currency=CNY&amp;notes=吃_早餐</code>）。
          加到手機主畫面的 App 有可能讀不到網址上的參數，就在這裡貼。
        </p>
        <div class="apply-link-row">
          <input
            v-model="linkInput"
            class="input"
            type="text"
            inputmode="url"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            placeholder="貼上分享連結…"
            @keyup.enter="applyLinkInput"
          />
          <!-- 生成：把現在的人物、預設幣別與備注分類做成連結（放在「套用」左邊） -->
          <button class="btn btn-icon generate-btn" @click="generateShareLink">生成</button>
          <!-- 複製：把框裡的連結複製到剪貼簿（也在「套用」左邊，整排不換行） -->
          <button
            class="btn btn-icon copy-btn"
            :class="{ 'is-busy': !linkInput.trim() }"
            :aria-disabled="!linkInput.trim()"
            title="複製框裡的分享連結"
            @click="copyShareLink"
          >
            複製
          </button>
          <button
            class="btn btn-icon btn-primary"
            :class="{ 'is-busy': !linkInput.trim() }"
            :aria-disabled="!linkInput.trim()"
            @click="applyLinkInput"
          >
            套用
          </button>
        </div>
        <p class="hint">
          「生成」會把<strong>現在的人物、預設幣別與所有備注分類</strong>做成上面那種連結，
          填進框裡並複製到剪貼簿，可以傳給別人（或自己在另一台裝置開）。
        </p>
        <p class="hint">
          貼上的內容會留在這個框裡（除非你自己改掉或清空），重置也不會消失；
          從連結帶進來的備注分類也一樣會保留。
        </p>
      </section>

      <!-- 辨識與輸入：暫停 OCR、付款時間的「現在」按鈕 -->
      <section class="card">
        <div class="card-head card-head-inline">
          <h2>辨識與輸入</h2>
        </div>

        <label class="checkbox">
          <input v-model="pauseOcr" type="checkbox" @change="onPauseOcrChange" />
          暫停圖片 OCR（上傳的圖片先不辨識）
        </label>
        <p class="hint">
          勾選之後上傳的圖片<strong>完全不會執行辨識</strong>，狀態直接標成「已跳過辨識」
          （金額與時間自己填）。已經在排隊的也會一起停下來，要跑再自己按那一筆的重新辨識。
        </p>
        <p class="hint">
          付款時間的日曆裡固定有一顆「<strong>現在</strong>」按鈕（面板最下面一排），
          點一下就填成現在（例：<code>2026-09-28 12:46</code>），填完算「你自己填的」，重新辨識不會被蓋掉。
        </p>
      </section>

      <section class="card">
        <div class="card-head card-head-inline">
          <h2>顯示模式</h2>
        </div>
        <p class="hint">
          普通文字模式只會把「付款記錄」那一區變成表格（每列只剩一個「圖片」按鈕），
          其他區塊都不變。再按一次這個按鈕就會切回正常模式；重新整理或重新打開 App
          也會回到正常模式。
        </p>
        <button
          class="btn"
          :class="{ 'btn-primary': plainMode }"
          :aria-pressed="plainMode ? 'true' : 'false'"
          @click="togglePlainMode"
        >
          {{ plainMode ? '切換回正常模式' : '切換成普通文字模式' }}
        </button>
        <p class="hint">目前：{{ plainMode ? '普通文字模式' : '正常模式' }}</p>

        <div class="display-switch-row">
          <div class="display-switch-text">
            <strong>美麗卡片模式</strong>
            <p class="hint">
              開啟後，主頁的付款記錄改成另一種風格的卡片：只顯示已選受益人、沒有全選／更多等按鈕；
              按卡片上的「編輯」時只有那一筆變回原本的編輯模式。關閉後所有內容都維持不變。
            </p>
          </div>
          <button
            type="button"
            class="toggle-switch"
            :class="{ 'is-on': cardMode }"
            role="switch"
            :aria-checked="cardMode ? 'true' : 'false'"
            aria-label="美麗卡片模式"
            @click="toggleCardMode"
          >
            <span class="toggle-knob" />
          </button>
        </div>
        <p class="hint">目前：{{ cardMode ? '美麗卡片模式' : '正常編輯模式' }}</p>
      </section>

      <!-- 顏色：三種用途共用一個選盤（7 個內建色 ＋ 自己輸入 HTML 色碼） -->
      <section class="card">
        <div class="card-head card-head-inline">
          <h2>顏色</h2>
        </div>
        <p class="hint">
          先選下面<strong>要改哪一種</strong>，再用同一個色盤挑顏色（或自己輸入 HTML 色碼）。
          「鎖定框線」是鎖定那一筆時的外框與標記；「選取外框」是你點某一筆時亮起來的外框；
          「還沒填完」是依「匯出前先檢查」的規則，欄位有缺的那幾筆要用的顏色。
        </p>

        <!-- 三個用途的切換（每個都顯示自己目前的顏色） -->
        <div class="color-tabs">
          <button
            v-for="slot in COLOR_SLOTS"
            :key="slot.key"
            type="button"
            class="color-tab"
            :class="{ on: colorTab === slot.key }"
            :aria-pressed="colorTab === slot.key ? 'true' : 'false'"
            @click="colorTab = slot.key"
          >
            <span class="color-tab-dot" :style="{ background: slot.color.value }" />
            {{ slot.label }}
          </button>
        </div>

        <div class="color-row">
          <div class="swatches">
            <button
              v-for="c in COLOR_PRESETS"
              :key="`${activeSlot.key}-${c.hex}`"
              type="button"
              class="swatch"
              :class="{ on: activeSlot.color.value === c.hex }"
              :style="{ background: c.hex }"
              :title="c.name"
              :aria-label="`${activeSlot.label}用${c.name}`"
              :aria-pressed="activeSlot.color.value === c.hex ? 'true' : 'false'"
              @click="pickColorFor(c.hex)"
            />
          </div>
          <div class="color-code-row">
            <input
              v-model="activeSlot.draft.value"
              class="input color-code"
              type="text"
              maxlength="7"
              spellcheck="false"
              autocapitalize="off"
              autocorrect="off"
              :placeholder="activeSlot.preset"
              :aria-label="`${activeSlot.label}的 HTML 色碼`"
              @change="applyColorDraft()"
              @keyup.enter="applyColorDraft()"
            />
            <button type="button" class="btn btn-icon" @click="activeSlot.color.value = activeSlot.preset">預設色</button>
            <span class="color-preview" :style="{ background: activeSlot.color.value }" />
          </div>
          <p class="hint">{{ activeSlot.hint }}</p>
          <p v-if="badColor === activeSlot.key" class="hint color-bad">
            色碼要像 <code>{{ activeSlot.preset }}</code>（3 或 6 位十六進位），已還原成目前用的顏色。
          </p>
        </div>

        <p class="hint">顏色存在本機，重新整理或重開 App 都還在；「重置」不會清掉這個設定。</p>
      </section>

      <!-- 看圖標記預設：打開標記模式後，新標記預設的透明度與顏色 -->
      <section class="card">
        <div class="card-head card-head-inline">
          <h2>看圖標記預設</h2>
        </div>
        <p class="hint">
          打開標記模式後，新建立的標記會用這裡設定的透明度與顏色（已經建立的標記不會被改）。
        </p>
        <div class="mark-defaults">
          <div class="mark-default-row">
            <span class="mark-default-label">透明度</span>
            <input
              class="mark-opacity-range"
              type="range"
              :min="MIN_MARK_OPACITY"
              :max="MAX_MARK_OPACITY"
              step="1"
              :value="markDefaultOpacity"
              aria-label="新標記預設透明度"
              @input="setDefaultOpacity($event.target.value)"
            />
            <input
              class="input mark-opacity-num"
              type="number"
              :min="MIN_MARK_OPACITY"
              :max="MAX_MARK_OPACITY"
              step="1"
              inputmode="numeric"
              :value="markDefaultOpacity"
              aria-label="新標記預設透明度數值"
              @input="onDefaultOpacityNumber"
              @change="onDefaultOpacityCommit"
              @blur="onDefaultOpacityCommit"
            />
            <span class="mark-opacity-unit" aria-hidden="true">%</span>
          </div>
          <div class="mark-default-row">
            <span class="mark-default-label">顏色</span>
            <div class="mark-color-target" role="group" aria-label="要變更新標記的哪個預設顏色">
              <button
                type="button"
                class="mark-seg"
                :class="{ on: defaultColorTarget === 'mark' }"
                :aria-pressed="defaultColorTarget === 'mark'"
                title="新標記的底色"
                @click="defaultColorTarget = 'mark'"
              >
                標記
              </button>
              <button
                type="button"
                class="mark-seg"
                :class="{ on: defaultColorTarget === 'text' }"
                :aria-pressed="defaultColorTarget === 'text'"
                title="新標記的文字顏色"
                @click="defaultColorTarget = 'text'"
              >
                文字
              </button>
            </div>
            <div class="mark-swatches" role="group" :aria-label="defaultColorTarget === 'text' ? '預設文字顏色' : '預設標記底色'">
              <button
                v-for="c in PICKER_COLORS"
                :key="`default-${c}`"
                type="button"
                class="mark-swatch"
                :class="{ on: defaultColorValue === c }"
                :style="{ '--sw': c }"
                :aria-label="`預設${defaultColorTarget === 'text' ? '文字' : '標記'}顏色 ${c}`"
                :title="c"
                @click="setDefaultColor(c)"
              />
              <label
                class="mark-swatch mark-swatch-custom"
                :class="{ on: defaultColorIsCustom, 'is-custom': defaultColorIsCustom }"
                :style="{ '--sw': defaultColorValue }"
                title="自訂顏色"
              >
                <input
                  type="color"
                  class="mark-color-input"
                  :value="defaultColorValue"
                  aria-label="自訂預設顏色"
                  @input="setDefaultColor($event.target.value)"
                />
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </label>
            </div>
          </div>
          <div class="mark-default-row">
            <span class="mark-default-label">預覽</span>
            <span
              class="mark-default-preview"
              :style="{
                background: markDefaultColor,
                color: markDefaultTextColor,
                opacity: markDefaultOpacity / 100,
              }"
            >
              標記預覽
            </span>
          </div>
        </div>
        <p class="hint">設定存在本機，重新整理或重開 App 都還在；「重置」不會清掉這個設定。</p>
      </section>

      <!-- 匯出與傳輸：把資料帶出去的三種方式（文字／圖片／另一台裝置）
           跟「備注分類管理」一樣預設收起，點標題才展開 -->
      <section class="card">
        <details class="fold">
          <summary>
            <span class="fold-title">匯出與傳輸</span>
            <span class="count">3</span>
          </summary>
          <div class="fold-body">
            <p class="hint">三種把資料帶出去的方式，全部在這台裝置上完成，不會上傳到任何伺服器。</p>

            <div class="io-list">
          <section class="io-item">
            <div class="io-head">
              <h3>匯出文字（不含圖片）</h3>
              <span class="io-tag">可貼進 Excel</span>
            </div>
            <p class="hint">
              <code>付錢人 → 受益人 → 錢 → 備注 → 付款時間</code>，Tab 分隔、第一行是欄位名稱；
              貼到 Excel 會自動分欄。付款時間沒填的就留空。
            </p>
            <div class="head-actions">
              <button class="btn" @click="exportTextOnly">下載 .txt</button>
              <button class="btn btn-primary" @click="copyTextOnly">複製文字</button>
            </div>
          </section>

          <section class="io-item">
            <div class="io-head">
              <h3>匯出圖片</h3>
              <span class="io-tag">主圖＋附加圖片</span>
            </div>
            <p class="hint">
              每一筆記錄的圖片都匯出成獨立檔案，檔名是
              <code>序號-付錢人-金額-幣別-付款時間</code>（例：<code>001-Vincent-45-MOP-2026-09-06.jpg</code>），
              同一筆的第 2 張以後加 <code>-2</code>、<code>-3</code>。沒有圖片的記錄會跳過。
            </p>
            <p class="hint">
              <strong>不會打包成 zip</strong>：手機／平板按下去會開系統的分享面板（iOS 可以一次
              「儲存 N 張影像」到照片），電腦會請你選一個資料夾直接寫檔；兩個都不支援的瀏覽器才會
              打包成一個 zip 下載。「壓縮圖」跟備份匯出用同一組設定（短邊至少 700px、JPEG、目標壓到原本的 1/3）。
            </p>
            <div class="head-actions">
              <button
                class="btn"
                :class="{ 'is-busy': imagesBusy }"
                :aria-disabled="imagesBusy"
                @click="exportImages(false)"
              >
                匯出原圖
              </button>
              <button
                class="btn btn-primary"
                :class="{ 'is-busy': imagesBusy }"
                :aria-disabled="imagesBusy"
                @click="exportImages(true)"
              >
                匯出壓縮圖
              </button>
            </div>
          </section>

          <!-- QR CODE 傳輸：用螢幕與鏡頭把完整備份傳給另一台裝置
               （decimen 光學傳輸，已整合進這個 App，見 src/components/DecimenPanel.vue） -->
          <section class="io-item">
            <div class="io-head">
              <h3>QR CODE 傳輸</h3>
              <span class="io-tag">螢幕 → 鏡頭，不用網路</span>
            </div>
            <p class="hint">
              兩台裝置都開這個 App（同一個 https 網址），一台按「<strong>QR CODE 匯出</strong>」讓畫面變成動畫 QR，
              另一台按「<strong>QR CODE 匯入</strong>」用鏡頭掃，收完會<strong>自動匯入</strong>。
              <strong>中間完全不需要網路</strong>，資料是用螢幕的光傳過去的，不會上傳到任何伺服器。
            </p>
            <p class="hint">
              傳的是<strong>完整備份（含圖片）</strong>：圖片越多要傳越久（實測大約每秒 200KB，
              10MB 大概 50 秒）。畫面調到最亮、兩台拿穩、距離 15～30 公分最順。
              <strong>相機只在 https 或 localhost 提供</strong>，用區域網的 <code>http://192.168.x.x</code> 開時不能掃。
            </p>
            <div class="head-actions">
              <button
                class="btn btn-primary"
                :class="{ 'is-busy': qrBusy }"
                :aria-disabled="qrBusy"
                @click="qrExport"
              >
                QR CODE 匯出
              </button>
              <button class="btn" :class="{ 'is-busy': qrBusy }" :aria-disabled="qrBusy" @click="qrImport">
                QR CODE 匯入
              </button>
            </div>
          </section>
            </div>
          </div>
        </details>
      </section>

      <!-- 匯出前的檢查：預設要檢查，關掉之後就不會擋 -->
      <section class="card">
        <div class="card-head card-head-inline">
          <h2>匯出前先檢查</h2>
        </div>
        <label class="checkbox">
          <input v-model="checkBeforeExport" type="checkbox" />
          匯出前先檢查每筆記錄的必填欄位
        </label>
        <p class="hint">
          勾選時，按「匯出」（JSON 備份）或上面的「下載 .txt」會先檢查每筆記錄；有缺會列出是哪幾筆、
          缺什麼，並停下不匯出。<strong>圖片不算必填</strong>（手動新增的記錄可以沒有圖片）。
          「複製文字」不受這個設定影響。
        </p>

        <!-- 檢查哪些欄位：勾選框 ＋ N選M 群組 -->
        <details class="fold">
          <summary>
            <span class="fold-title">檢查哪些欄位</span>
            <span class="count">{{ exportRuleSummary }}</span>
          </summary>
          <div class="fold-body">
            <p class="hint">
              勾選＝這個欄位一定要填（<strong>預設五個都勾</strong>）。下面的 <strong>N選M 群組</strong>則是
              「這幾個欄位裡至少要有 N 個」，例如付款時間與備注「二選一」——<strong>預設沒有群組</strong>，
              要自己按下面的按鈕加。同一個欄位可以放進多個群組，但<strong>要先在上面勾選</strong>
              才能選進群組；被群組用到的欄位就由群組決定要填幾個。
            </p>

            <div class="field-picks">
              <label v-for="f in EXPORT_FIELDS" :key="f.key" class="checkbox">
                <input
                  type="checkbox"
                  :checked="isFieldChecked(f.key)"
                  @change="toggleFieldChecked(f.key, $event.target.checked)"
                />
                {{ f.name }}
                <span v-if="groupsUsingField(f.key)" class="tag-in-group">在 N選M 裡</span>
              </label>
            </div>

            <div v-for="(g, i) in exportRules.groups" :key="g.id" class="rule-group">
              <div class="rule-group-head">
                <span class="rule-group-title">N選M 群組 {{ i + 1 }}</span>
                <span class="spacer" />
                <button type="button" class="btn btn-icon btn-danger" @click="removeRuleGroup(g)">
                  刪除群組
                </button>
              </div>
              <p v-if="!exportCheckedFields.length" class="hint">先在上面勾選欄位，這裡才挑得到。</p>
              <div v-else class="rule-group-fields">
                <label v-for="f in exportCheckedFields" :key="f.key" class="checkbox">
                  <input
                    type="checkbox"
                    :checked="g.fields.includes(f.key)"
                    @change="toggleGroupField(g, f.key, $event.target.checked)"
                  />
                  {{ f.name }}
                </label>
              </div>
              <div class="rule-row">
                <span class="rule-name">至少要填</span>
                <input
                  class="input rule-min"
                  type="number"
                  min="1"
                  :max="Math.max(1, g.fields.length)"
                  :value="g.min"
                  @input="setGroupMin(g, $event.target.value)"
                />
                <span class="hint">
                  個（這一組有 {{ g.fields.length }} 個欄位{{
                    g.fields.length ? `：${g.fields.map(fieldName).join('、')}` : ''
                  }}）
                </span>
              </div>
            </div>

            <div class="rule-actions">
              <button type="button" class="btn" @click="addRuleGroup">＋ 增加 N選M 群組</button>
              <button type="button" class="btn" @click="resetExportRules">DEFAULT（回復預設）</button>
            </div>
          </div>
        </details>

        <!-- 要檢查哪幾筆：新上傳的記錄預設都要檢查 -->
        <details class="fold">
          <summary>
            <span class="fold-title">要檢查哪幾筆記錄</span>
            <span class="count">{{ exportCheckedCount }} / {{ records.length }}</span>
          </summary>
          <div class="fold-body">
            <p class="hint">
              取消勾選的記錄，匯出時就不會檢查它（例如某一筆本來就沒有備注）。
              新上傳的記錄預設都會檢查。
            </p>
            <div v-if="records.length" class="rule-actions">
              <button type="button" class="btn btn-icon" @click="setAllExportCheck(true)">全部都要檢查</button>
              <button type="button" class="btn btn-icon" @click="setAllExportCheck(false)">全部都不用檢查</button>
            </div>
            <ul v-if="records.length" class="check-list">
              <li v-for="r in records" :key="r.id" class="check-item">
                <label class="checkbox">
                  <input
                    type="checkbox"
                    :checked="r.checkExport !== false"
                    @change="setExportCheck(r, $event.target.checked)"
                  />
                  <span class="check-seq">{{ seqLabels.get(r.id) ?? '' }}</span>
                  <span class="check-file" :title="r.fileName">{{ r.fileName }}</span>
                </label>
              </li>
            </ul>
            <p v-else class="hint">還沒有任何記錄。</p>
          </div>
        </details>
      </section>

      <section class="card">
        <div class="card-head card-head-inline">
          <h2>更新</h2>
        </div>
        <p class="hint">
          按下去會先問有沒有新版本，有就更新完再重新載入。加到手機主畫面的 App 沒有網址列，
          平常就用這個按鈕更新。
        </p>
        <button
          class="btn"
          :class="{ 'is-busy': refreshing }"
          :aria-disabled="refreshing"
          @click="refreshApp"
        >
          {{ refreshing ? '更新中…' : '檢查更新並重新載入' }}
        </button>
      </section>

      <section class="card">
        <div class="card-head card-head-inline">
          <h2>資料統計</h2>
        </div>
        <ul class="stat-list">
          <li><span>付款記錄</span><strong>{{ records.length }} 筆</strong></li>
          <li><span>人物</span><strong>{{ persons.length }} 位</strong></li>
          <li><span>備注分類</span><strong>{{ noteCategories.length }} 個</strong></li>
          <li>
            <span>你的資料用量</span>
            <strong>{{ mb(ownUsage.total) }}（圖片 {{ mb(ownUsage.images) }}）</strong>
          </li>
          <!-- 只有 ?admin=1 才看得到瀏覽器回報的整體用量（含 OCR 引擎等系統檔案） -->
          <li v-if="isAdmin">
            <span>瀏覽器已用空間（含系統檔案）</span>
            <strong>{{ mb(storageInfo.usage) }}<template v-if="storageInfo.quota"> / {{ mb(storageInfo.quota) }}</template></strong>
          </li>
          <li>
            <span>永久儲存</span>
            <strong>{{ storageInfo.persisted ? '已取得' : '未取得（空間不足時可能被清掉）' }}</strong>
          </li>
          <li>
            <span>離線快取</span>
            <strong>{{ offlineReady ? '已就緒' : '尚未就緒' }}</strong>
          </li>
        </ul>
      </section>

      <section class="card">
        <div class="card-head card-head-inline">
          <h2>版本資訊</h2>
        </div>
        <ul class="stat-list">
          <li><span>建置時間</span><strong>{{ buildTimeText }}</strong></li>
          <li><span>離線可用</span><strong>{{ offlineReady ? '是' : '重新載入一次就會好' }}</strong></li>
          <li><span>授權</span><strong>AGPL-3.0-or-later</strong></li>
        </ul>
      </section>
    </div>

    <!-- ================= 主畫面 ================= -->
    <template v-else-if="view === 'main'">
    <header class="head">
      <div class="head-text">
        <h1>{{ pageTitle }}</h1>
        <p class="hint">上傳付款截圖，自動整理成可編輯的記錄。資料只存在這台裝置的瀏覽器裡。</p>
      </div>
      <div class="head-btns">
        <button class="btn" @click="exportBackup">匯出</button>
        <button class="btn" @click="importInputEl.click()">匯入</button>
        <button class="btn" @click="openSettings">設定</button>
        <button class="btn btn-danger" @click="resetAll">重置</button>
      </div>
      <input
        ref="importInputEl"
        class="sr-only"
        type="file"
        accept="application/json,.json"
        multiple
        @change="onImportFile"
      />
    </header>

    <p v-if="storageError" class="alert">{{ storageError }}</p>

    <!-- 網址加 ?paste=1 才會出現：貼上測試頁（每一步都會寫出來，並且真的新增記錄） -->
    <section v-if="pasteDiagOn" class="card">
      <div class="card-head card-head-inline">
        <h2>貼上測試</h2>
      </div>
      <p class="hint">
        1. 先去 WeChat 長按圖片 → 複製。2. 在下面虛線格裡長按 →「貼上」→ 等 2～5 秒。
        3. 面板會逐張寫出「fetch / canvas / 解碼」的結果，以及最後新增了幾筆記錄。
        4. 把整段畫面截圖給我（連同微信原文純文字）。
      </p>
      <button class="btn" @click="readClipboardDiag">用剪貼簿 API 讀一次（https 才有用）</button>
      <pre v-if="pasteDiag.api" class="diag-out">{{ pasteDiag.api }}</pre>
      <div
        ref="diagBoxEl"
        class="paste-box"
        contenteditable="true"
        role="textbox"
        aria-label="長按這裡貼上圖片"
        inputmode="none"
        @paste="onDiagPaste"
      />
      <pre v-if="pasteDiag.event" class="diag-out">{{ pasteDiag.event }}</pre>
      <pre v-if="pasteDiag.dom" class="diag-out">{{ pasteDiag.dom }}</pre>
      <pre v-if="pasteDiag.grab" class="diag-out">{{ pasteDiag.grab }}</pre>
      <pre v-if="pasteDiag.result" class="diag-out">{{ pasteDiag.result }}</pre>
    </section>

    <section class="card">
      <div class="card-head card-head-inline">
        <h2>人物</h2>
        <button class="btn btn-primary" @click="openCreatePerson">新增人物</button>
      </div>

      <p v-if="!persons.length" class="empty">
        還沒有任何人物。先新增一位並勾選「這是我自己」，之後的付款人預設就是他；
        也可以到「設定」貼上分享連結，一次把人物、幣別與備注分類帶進來。
      </p>

      <ul v-else class="people">
        <li v-for="p in persons" :key="p.id" class="person">
          <span class="avatar" aria-hidden="true">{{ p.name.slice(0, 1) }}</span>
          <span class="person-name" :title="p.name">{{ p.name }}</span>
          <!-- 固定寬度的一欄：每一列的「自己」「N 筆」標籤才會左右對齊 -->
          <span class="person-meta">
            <!-- 「自己」也佔一個固定格子，沒有的時候留空，後面的標籤才不會位移 -->
            <span class="person-self">
              <span v-if="p.isSelf" class="tag">自己</span>
            </span>
            <span
              v-if="usedCount(p)"
              class="tag tag-used"
              :title="`付款人 ${personUsage(p.id).payer} 筆、受益人 ${personUsage(p.id).beneficiary} 筆，不能刪除`"
            >
              {{ usedCount(p) }} 筆
            </span>
            <span v-if="p.aliases?.length" class="aliases" :title="p.aliases.join('、')">
              別名 {{ p.aliases.join('、') }}
            </span>
          </span>
          <span class="spacer" />
          <button class="btn btn-icon" @click="openEditPerson(p)">修改</button>
          <button class="btn btn-icon btn-danger" @click="removePerson(p)">刪除</button>
        </li>
      </ul>

      <p v-if="persons.length && !selfPerson" class="hint">
        目前沒有指定「自己」，請選擇誰是自己。
      </p>
    </section>

    <section class="card card-records" :class="{ 'is-flush': recFlush }">
      <div class="card-head">
        <h2>付款記錄 <span class="count">{{ records.length }}</span></h2>
        <div ref="payBarEl" class="head-actions">
          <label class="inline-field">
            <span class="lbl"
              ><span class="full-label">預設幣別</span><span class="short-label">幣別</span></span
            >
            <select v-model="defaultCurrency" class="input" @change="applyDefaultCurrency">
              <option value="">自動</option>
              <option v-for="c in currencyOptions" :key="c" :value="c">{{ c }}</option>
            </select>
          </label>
          <button class="btn" @click="addBlankRecord">
            <span class="full-label">新增記錄</span><span class="short-label">新增</span>
          </button>
          <button class="btn" @click="pasteImages">
            <span class="full-label">貼上圖片</span><span class="short-label">貼上</span>
          </button>
          <button class="btn btn-primary" @click="fileInputEl.click()">
            <span class="full-label">上傳圖片</span><span class="short-label">上傳</span>
          </button>
        </div>
      </div>

      <input
        ref="fileInputEl"
        class="sr-only"
        type="file"
        accept="image/*"
        multiple
        @change="onPickImages"
      />

      <div v-if="ocrBusy" class="ocr-bar">
        <div class="ocr-track">
          <div class="ocr-fill" :style="{ width: `${ocrPercent}%` }" />
        </div>
        <div class="ocr-row">
          <!--
            張數是整個佇列，百分比是「這一張」現在跑到哪裡。
            百分比排在檔名前面：手機上這一行會被截掉，重要的數字要留在前面。
          -->
          <span class="hint ocr-now">
            辨識中 {{ ocrDone }}/{{ ocrTotal }}（<strong class="ocr-percent">{{ ocrFilePercent }}%</strong>）｜{{ ocrLabel }}<span
              v-if="ocrStage"
              class="ocr-stage"
              >｜{{ ocrStage }}</span
            >
          </span>
          <span class="spacer" />
          <button type="button" class="btn btn-icon" @click="skipCurrentOcr">跳過這張</button>
          <button type="button" class="btn btn-icon" @click="stopOcr">全部停止</button>
        </div>
      </div>

      <!-- 停止後還有沒辨識的：給一個繼續的按鈕 -->
      <div v-else-if="pendingOcrCount" class="ocr-bar">
        <div class="ocr-row">
          <span class="hint">有 {{ pendingOcrCount }} 張等待辨識</span>
          <span class="spacer" />
          <button type="button" class="btn btn-icon" @click="runOcr">繼續辨識</button>
        </div>
      </div>

      <p v-if="!records.length" class="empty">
        還沒有記錄。可以「上傳圖片」一次選多張、「貼上圖片」貼上剪貼簿的截圖，或「新增記錄」自己填。
      </p>

      <!-- 普通文字模式：只有文字與一個「圖片」按鈕，點欄位可以直接改（美麗卡片模式優先） -->
      <div v-else-if="!cardMode && plainMode" class="plain-wrap">
        <p class="hint plain-tip">點欄位就可以直接修改（付錢人、受益人也可以選）。</p>
        <!-- 沒有圖片的那一列按「無」補圖用（跟卡片上的「無圖」一樣，可以一次選多張） -->
        <input
          ref="plainPickEl"
          class="sr-only"
          type="file"
          accept="image/*"
          multiple
          @change="onPlainPick"
        />
        <table class="plain-table">
          <thead>
            <tr>
              <th>序號</th>
              <th>付錢人</th>
              <th>受益人</th>
              <th>錢</th>
              <th>備注</th>
              <th>付款時間</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(r, i) in records"
              :key="r.id"
              class="plain-row"
              :class="{ on: selectedId === r.id, locked: r.locked, needs: needIds.has(r.id) && !r.locked }"
              @click="selectRecord(r)"
            >
              <td
                class="plain-seq"
                :title="
                  r.locked
                    ? '這筆記錄已鎖定｜點一下可以解除'
                    : `來源：${r.source || '本機'}｜點一下可重新命名`
                "
                @click="renameSourceFrom(r)"
              >
                {{ seqLabels.get(r.id) ?? '' }}
              </td>
              <td
                v-for="(cell, j) in plainRows[i] ?? []"
                :key="j"
                class="plain-cell"
                :title="r.locked ? '這筆記錄已鎖定｜點一下可以解除' : '點一下修改'"
                @click="editPlainCell(r, ['payer', 'beneficiaries', 'amount', 'note', 'time'][j])"
              >
                {{ cell || '—' }}
              </td>
              <td class="plain-img">
                <button
                  v-if="r.url"
                  class="btn btn-icon"
                  :title="imageCount(r) > 1 ? `這筆有 ${imageCount(r)} 張圖片` : '看圖片'"
                  @click="openViewer(r)"
                >
                  圖片
                  <!-- 多張圖片：加一個「多張」圖示 -->
                  <svg
                    v-if="imageCount(r) > 1"
                    viewBox="0 0 24 24"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="3" width="12" height="12" rx="2" />
                    <path d="M15 21H5a2 2 0 0 1-2-2V9" />
                  </svg>
                </button>
                <!-- 沒有圖片時也可以補圖（跟卡片上的「無圖」縮圖一樣） -->
                <button
                  v-else
                  class="btn btn-icon"
                  :disabled="r.locked"
                  :title="r.locked ? '已鎖定，要補圖片請先解除' : '點一下上傳這筆的圖片'"
                  @click="pickPlainImage(r)"
                >
                  無
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else-if="cardMode" class="recs">
        <template v-for="r in records" :key="r.id">
          <ShowcaseCard
            v-if="editingCardId !== r.id"
            :record="r"
            :persons="persons"
            :index-label="seqLabels.get(r.id) ?? ''"
            :active="selectedId === r.id"
            :now="nowMs"
            @view="openViewer"
            @select="selectRecord"
            @edit="startEditCard"
          />
          <RecordCard
            v-else
            :record="r"
            :persons="persons"
            :note-categories="noteCategories"
            :index-label="seqLabels.get(r.id) ?? ''"
            :active="selectedId === r.id"
            :now="nowMs"
            :needs="needIds.has(r.id)"
            :miss-fields="needFields.get(r.id) ?? []"
            :in-card-edit="true"
            @view="openViewer"
            @remove="removeRecord"
            @more="openMoreRecord"
            @retry="retryOcr"
            @skip="skipOcr"
            @rename-source="renameSourceFrom"
            @pick-note="onPickNoteCategory"
            @save-note="onSaveNoteCategory"
            @attach="attachImage"
            @select="selectRecord"
            @edit-splits="openSplitDialog"
            @finish-card-edit="finishEditCard"
          />
        </template>
      </div>

      <div v-else class="recs">
        <RecordCard
          v-for="r in records"
          :key="r.id"
          :record="r"
          :persons="persons"
          :note-categories="noteCategories"
          :index-label="seqLabels.get(r.id) ?? ''"
          :active="selectedId === r.id"
          :now="nowMs"
          :needs="needIds.has(r.id)"
          :miss-fields="needFields.get(r.id) ?? []"
          @view="openViewer"
          @remove="removeRecord"
          @more="openMoreRecord"
          @retry="retryOcr"
          @skip="skipOcr"
          @rename-source="renameSourceFrom"
          @pick-note="onPickNoteCategory"
          @save-note="onSaveNoteCategory"
          @attach="attachImage"
          @select="selectRecord"
          @edit-splits="openSplitDialog"
        />
      </div>
    </section>
    </template>

    <dialog ref="selfDialogEl" class="dialog" @close="onSelfDialogClose">
      <form @submit.prevent="confirmSelf">
        <h3 class="dialog-head">請選擇誰是自己</h3>
        <div class="dialog-body">
          <p class="hint">
            付款記錄要知道「自己」是誰（付錢人預設就是他）。選好之後才能上傳圖片或新增記錄。
          </p>
          <div class="self-options">
            <button
              v-for="p in persons"
              :key="p.id"
              type="button"
              class="self-option"
              :class="{ on: selfChoice === p.id }"
              @click="selfChoice = p.id"
            >
              {{ p.name }}
            </button>
          </div>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" @click="selfDialogEl.close()">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="!selfChoice">確定</button>
        </div>
      </form>
    </dialog>

    <!-- 剪貼簿讀不到圖時彈出來請使用者長按貼上（iPhone Safari）。刻意不自動對焦 -->
    <dialog ref="pasteDialogEl" class="dialog paste-dialog" @close="onPasteDialogClose">
      <h3 class="dialog-head">貼上圖片</h3>
      <div class="dialog-body">
        <p class="hint">{{ pasteHint }}</p>
        <div
          ref="pasteBoxEl"
          class="paste-box"
          contenteditable="true"
          role="textbox"
          aria-label="長按這裡貼上圖片"
          inputmode="none"
          @paste="onPasteBox"
        />
        <!-- 直接讀剪貼簿失敗時的技術細節（方便回報；成功的話不會有這個） -->
        <details v-if="pasteFailDetail" class="paste-detail">
          <summary>為什麼讀不到？（技術細節）</summary>
          <pre class="diag-out">{{ pasteFailDetail }}</pre>
        </details>
      </div>
      <div class="dialog-foot">
        <button type="button" class="btn" @click="closePasteDialog()">關閉</button>
      </div>
    </dialog>

    <dialog ref="alignDialogEl" class="dialog align" @close="onAlignDialogClose">
      <form @submit.prevent="confirmAlign">
        <h3 class="dialog-head">對齊人物</h3>
        <div class="dialog-body">
          <p class="hint">
            這幾個名字在匯入檔裡沒見過。請確認要對應到已經有的人，還是建立新人物。
            對應過的寫法會記成別名，以後匯入會自動套用。
          </p>
          <div v-for="p in pendingImport?.needsDecision ?? []" :key="p.id" class="align-row">
            <span class="align-name">{{ p.name }}</span>
            <select v-model="pendingImport.decisions[p.id]" class="input">
              <option value="new">建立新人物</option>
              <option v-for="e in persons" :key="e.id" :value="e.id">
                對應到 {{ e.name }}{{ e.isSelf ? '（自己）' : '' }}
              </option>
            </select>
          </div>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" @click="cancelAlign">取消匯入</button>
          <button type="submit" class="btn btn-primary">確定並匯入</button>
        </div>
      </form>
    </dialog>

    <!-- 更多：鎖定／解除與刪除（刪除鈕從卡片搬到這裡，免得誤按） -->
    <dialog ref="moreDialogEl" class="dialog more" autofocus @close="moreRecord = null">
      <h3 class="dialog-head">更多</h3>
      <div v-if="moreRecord" class="dialog-body">
        <p class="more-title">
          <span class="more-seq">{{ seqLabels.get(moreRecord.id) ?? '' }}</span>
          <span class="more-file" :title="moreRecord.fileName">{{ moreRecord.fileName }}</span>
        </p>

        <!-- 改名：卡片上的名稱只是顯示，要改從這裡改（鎖定的不能改） -->
        <div class="field more-rename">
          <label class="lbl" for="more-record-name">名稱</label>
          <div class="more-rename-row">
          <input
            id="more-record-name"
            v-model="moreName"
            class="input"
            maxlength="120"
            placeholder="例如：eat.png"
            :disabled="!!moreRecord.locked"
            @keydown.enter.prevent="renameFromMore"
          />
          <button
            type="button"
            class="btn btn-primary"
            :class="{ 'is-busy': !canRenameFromMore }"
            :aria-disabled="!canRenameFromMore"
            @click="renameFromMore"
          >
            儲存
          </button>
          </div>
          <span v-if="moreRecord.locked" class="hint">已鎖定，要改名請先解除鎖定。</span>
          <span v-else-if="!moreName.trim()" class="hint">名稱不能空白。</span>
        </div>

        <p v-if="moreRecord.locked" class="more-state more-state-locked">
          已鎖定：這筆記錄的付錢人、付款時間、金額、備注、受益人、重新辨識與補圖都不能改，
          圖片還是可以按「圖片」放大看。
        </p>
        <p v-else class="more-state">
          鎖定之後，這筆記錄的欄位、受益人、重新辨識與補圖都會停用（圖片還是可以放大看）；
          之後按「解除」就會恢復正常編輯，但「這張圖有多個金額，用哪一個？」不會再出現。
        </p>

        <button
          type="button"
          class="btn more-lock"
          :class="{ 'btn-primary': !moreRecord.locked }"
          @click="toggleLockFromMore"
        >
          {{ moreRecord.locked ? '解除鎖定' : '鎖定這筆記錄' }}
        </button>
        <button type="button" class="btn btn-danger more-delete" @click="deleteFromMore">
          刪除這筆記錄
        </button>
      </div>
      <div class="dialog-foot">
        <button type="button" class="btn" @click="closeMoreRecord()">關閉</button>
      </div>
    </dialog>

    <dialog
      ref="viewerEl"
      class="dialog viewer"
      :class="{ 'is-annotating': markPanelOpen }"
      @close="onViewerClosed"
    >
      <div v-if="viewing" class="viewer-body">
        <div class="viewer-bar">
          <span class="file" :title="currentImage?.fileName || viewing.fileName">
            {{ currentImage?.fileName || viewing.fileName }}
          </span>
          <!-- 這一筆有幾張圖片、現在看第幾張 -->
          <span v-if="viewingImages.length > 1" class="img-counter">
            {{ viewIndex + 1 }} / {{ viewingImages.length }}
          </span>
          <span v-else-if="viewingImages.length === 1" class="img-counter">1 / 1</span>
          <span class="hint">{{ fmtDateTime(viewing.fileTime) }}</span>
          <!-- 手機版：百分比放在日期右邊；桌機版這顆隱藏，用下面群組裡那顆 -->
          <span class="zoom-value only-rwd">{{ Math.round(zoom * 100) }}%</span>
          <span class="spacer" />
          <!-- 標記按鈕：在縮放按鈕的左手邊（桌機版在這一排，手機版在下面那一排） -->
          <button
            v-if="!viewing.locked"
            type="button"
            class="btn btn-icon mark-toggle"
            :class="{ 'is-active': markPanelOpen }"
            :aria-expanded="markPanelOpen"
            :aria-pressed="markPanelOpen"
            aria-label="標記"
            title="標記：選人物後在圖片上放標記，或加入文字"
            @click="toggleMarkPanel"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11z" />
              <circle cx="12" cy="10" r="2.5" />
            </svg>
          </button>
          <span class="zoom-group">
            <!-- 桌機版：百分比放在「縮小」左邊 -->
            <span class="zoom-value">{{ Math.round(zoom * 100) }}%</span>
            <button type="button" class="btn btn-icon" aria-label="縮小" title="縮小" @click="zoomBy(1 / 1.25)">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.5" />
                <path d="M15.2 15.2 20 20" />
                <path d="M7.5 10.5h6" />
              </svg>
            </button>
            <button type="button" class="btn btn-icon" aria-label="放大" title="放大" @click="zoomBy(1.25)">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.5" />
                <path d="M15.2 15.2 20 20" />
                <path d="M10.5 7.5v6M7.5 10.5h6" />
              </svg>
            </button>
            <button type="button" class="btn btn-icon" @click="resetZoom">還原</button>
          </span>
        </div>

        <!-- 上一張／下一張與圖片管理（標記模式打開時整行收起來，關掉就回復） -->
        <div v-show="!markPanelOpen" class="viewer-gal">
          <template v-if="viewingImages.length > 1">
            <button
              type="button"
              class="btn btn-icon gal-nav"
              aria-label="上一張"
              title="上一張"
              @click="stepImage(-1)"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
            <button
              type="button"
              class="btn btn-icon gal-nav"
              aria-label="下一張"
              title="下一張"
              @click="stepImage(1)"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </template>
          <span class="spacer" />
          <template v-if="!viewing.locked">
            <button type="button" class="btn btn-icon" aria-label="上傳圖片" title="上傳圖片" @click="viewerPickEl.click()">
              上傳
            </button>
            <button
              type="button"
              class="btn btn-icon"
              aria-label="貼上圖片"
              title="貼上圖片"
              @click="pasteViewerImages"
            >
              貼上
            </button>
            <button
              type="button"
              class="btn btn-icon"
              :class="{ 'is-busy': currentImage?.isMain }"
              :aria-disabled="currentImage?.isMain"
              aria-label="設為縮圖"
              title="設為縮圖：把目前這張變成卡片的縮圖（並用它重新辨識）"
              @click="setViewerImageAsMain"
            >
              預設
            </button>
            <button
              type="button"
              class="btn btn-icon btn-danger gal-trash"
              aria-label="刪除這張"
              title="刪除這張圖片"
              @click="deleteViewerImage"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 7h16" />
                <path d="M9 7V5h6v2" />
                <path d="M6 7l1 13h10l1-13" />
                <path d="M10 11v6M14 11v6" />
              </svg>
            </button>
          </template>
          <span v-else class="hint">已鎖定：只能看圖，要加圖或刪圖請先解除</span>
          <input
            ref="viewerPickEl"
            class="sr-only"
            type="file"
            accept="image/*"
            multiple
            @change="addViewerImages"
          />
        </div>

        <!-- 標記面板：按了「標記」按鈕才出現
             第一行：人物名字＋T+ 加入文字
             第二行：所選標記的工具列（透明化 1–100、放大、縮小、移除）
             第三行：顏色（標記底色／文字顏色，7 色＋自訂色）
             第四行：標記金額／備註（永遠顯示，與分配金額頁雙向同步） -->
        <div v-if="markPanelOpen && !viewing.locked" class="mark-panel">
          <div class="mark-row mark-row-main" :class="{ 'is-text-mode': markTextMode }">
            <!-- 平常：人物名字選取（只有名字，沒有勾選框）＋ T+ 圖示 -->
            <div v-show="!markTextMode" class="mark-people" role="group" aria-label="選擇標記的人物">
              <button
                v-for="p in persons"
                :key="p.id"
                type="button"
                class="mark-person-chip"
                :class="{ on: markPersonId === p.id }"
                :aria-pressed="markPersonId === p.id ? 'true' : 'false'"
                :title="`點一下選取「${p.name}」，再點圖片放標記`"
                @click="toggleMarkPerson(p.id)"
              >
                <span class="mark-person-name">{{ p.name }}</span>
              </button>
              <span v-if="!persons.length" class="mark-people-empty">尚無人物</span>
            </div>
            <!-- 按了 T+ 才出現：輸入框放大到整行、人物名字收起來 -->
            <input
              v-show="markTextMode"
              ref="markInputEl"
              v-model="markText"
              class="input mark-text-input"
              type="text"
              :maxlength="MARK_TEXT_MAX"
              placeholder="輸入文字…"
              aria-label="其他文字"
              @keydown.enter.prevent="markText.trim() ? addTextMark() : closeTextMode()"
              @keydown.esc.prevent="closeTextMode"
            />
            <button
              type="button"
              class="btn btn-icon mark-text-add"
              aria-label="加入文字"
              title="加入文字"
              @click="onAddTextClick"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 6h10M9 6v12" />
                <path d="M17.5 11.5v6M14.5 14.5h6" />
              </svg>
              <span class="hide-rwd">加入文字</span>
            </button>
          </div>
          <div class="mark-row mark-row-tools" :class="{ 'is-idle': !selectedMark }">
            <label class="mark-opacity-label" for="mark-opacity-range" title="透明化（1–100）">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" />
                <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none" />
              </svg>
              <span class="hide-rwd">透明化</span>
            </label>
            <input
              id="mark-opacity-range"
              class="mark-opacity-range"
              type="range"
              :min="MIN_MARK_OPACITY"
              :max="MAX_MARK_OPACITY"
              step="1"
              :value="opacityShown"
              :disabled="!selectedMark"
              aria-label="透明化"
              @input="onOpacityRange"
            />
            <input
              class="input mark-opacity-num"
              type="number"
              :min="MIN_MARK_OPACITY"
              :max="MAX_MARK_OPACITY"
              step="1"
              inputmode="numeric"
              :value="opacityShown"
              :disabled="!selectedMark"
              aria-label="透明化數值"
              title="透明化（1–100）"
              @input="onOpacityNumber"
              @change="onOpacityCommit"
              @blur="onOpacityCommit"
            />
            <span class="mark-opacity-unit" aria-hidden="true">%</span>
            <button
              type="button"
              class="btn btn-icon mark-tool-btn"
              :class="{ 'is-busy': !selectedMark }"
              :aria-disabled="!selectedMark"
              aria-label="放大標記"
              title="放大標記"
              @click="scaleSelectedMark(1.15)"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" />
                <path d="M8 12h8M12 8v8" />
              </svg>
              <span class="hide-rwd">放大</span>
            </button>
            <button
              type="button"
              class="btn btn-icon mark-tool-btn"
              :class="{ 'is-busy': !selectedMark }"
              :aria-disabled="!selectedMark"
              aria-label="縮小標記"
              title="縮小標記"
              @click="scaleSelectedMark(1 / 1.15)"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" />
                <path d="M8 12h8" />
              </svg>
              <span class="hide-rwd">縮小</span>
            </button>
            <button
              type="button"
              class="btn btn-icon btn-danger mark-tool-btn"
              :class="{ 'is-busy': !selectedMark }"
              :aria-disabled="!selectedMark"
              aria-label="刪除標記"
              title="刪除標記"
              @click="removeSelectedMark"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 7h16" />
                <path d="M9 7V5h6v2" />
                <path d="M6 7l1 13h10l1-13" />
                <path d="M10 11v6M14 11v6" />
              </svg>
              <span class="hide-rwd">移除</span>
            </button>
          </div>
          <!-- 第三行：顏色（標記底色／文字顏色，7 個預設色＋自訂色） -->
          <div class="mark-row mark-row-colors" :class="{ 'is-idle': !selectedMark }">
            <div class="mark-color-target" role="group" aria-label="要變更標記的哪個顏色">
              <button
                type="button"
                class="mark-seg"
                :class="{ on: colorTarget === 'mark' }"
                :aria-pressed="colorTarget === 'mark'"
                title="變更標記底色"
                @click="colorTarget = 'mark'"
              >
                標記
              </button>
              <button
                type="button"
                class="mark-seg"
                :class="{ on: colorTarget === 'text' }"
                :aria-pressed="colorTarget === 'text'"
                title="變更文字顏色"
                @click="colorTarget = 'text'"
              >
                文字
              </button>
            </div>
            <div class="mark-swatches" role="group" :aria-label="colorTarget === 'text' ? '文字顏色' : '標記顏色'">
              <button
                v-for="c in PICKER_COLORS"
                :key="c"
                type="button"
                class="mark-swatch"
                :class="{ on: !!selectedMark && selectedColorValue === c }"
                :style="{ '--sw': c }"
                :aria-label="`${colorTarget === 'text' ? '文字' : '標記'}顏色 ${c}`"
                :title="c"
                :aria-disabled="!selectedMark"
                @click="pickMarkColor(c)"
              />
              <label
                class="mark-swatch mark-swatch-custom"
                :class="{ on: selectedColorIsCustom, 'is-custom': selectedColorIsCustom, 'is-busy': !selectedMark }"
                :style="{ '--sw': selectedColorValue }"
                title="自訂顏色"
              >
                <input
                  type="color"
                  class="mark-color-input"
                  :value="selectedColorValue"
                  :disabled="!selectedMark"
                  aria-label="自訂顏色"
                  @input="onCustomColor"
                />
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </label>
            </div>
          </div>
          <!-- 第四行：標記模式下永遠顯示，點圖上的人物標記後輸入金額／備註；
               與分配金額頁雙向同步，同名重複標記也算多筆 -->
          <div class="mark-row mark-row-bill">
            <select
              class="input mark-bill-person"
              :value="activeBillMarkId"
              aria-label="選擇要輸入金額的人物標記"
              @change="selectBillMark($event.target.value)"
            >
              <option value="">{{ markBillMarks.length ? '點圖上標記' : '尚無人物標記' }}</option>
              <option v-for="m in markBillMarks" :key="m.key" :value="m.key">
                {{ m.label }}
              </option>
            </select>
            <input
              class="input mark-bill-amount"
              type="text"
              inputmode="decimal"
              :value="activeBillEntry?.amountText ?? ''"
              :disabled="!activeBillEntry"
              :maxlength="SPLIT_EXPR_MAX"
              placeholder="金額"
              aria-label="標記金額"
              title="金額（支援 + - * / 括號）"
              @input="onBillAmountInput"
            />
            <input
              class="input mark-bill-note"
              type="text"
              :value="activeBillEntry?.content ?? ''"
              :disabled="!activeBillEntry"
              :maxlength="SPLIT_CONTENT_MAX"
              placeholder="備註"
              aria-label="標記備註"
              @input="onBillContentInput"
            />
            <span class="mark-bill-count" :title="`已建立 ${markBillMarks.length} 筆分配草稿`">
              {{ markBillMarks.length }} 筆
            </span>
          </div>
        </div>

        <p v-if="viewerMsg" class="viewer-msg">{{ viewerMsg }}</p>

        <div class="viewer-stage-wrap">
          <!-- 非標記模式點標籤：左上角只讀資訊卡（名字／金額／內容，沒有輸入框） -->
          <div v-if="markInfo" class="mark-info-card" role="status" aria-live="polite">
            <div class="mark-info-head">
              <span class="mark-info-dot" :style="{ background: markInfo.color }" />
              <span class="mark-info-name">{{ markInfo.name }}</span>
              <span class="mark-info-kind">{{ markInfo.isPerson ? '人物標記' : '文字標記' }}</span>
            </div>
            <div class="mark-info-line">
              <span class="mark-info-label">金額</span>
              <span class="mark-info-value">{{ markInfo.amount || '—' }}</span>
            </div>
            <div class="mark-info-line">
              <span class="mark-info-label">內容</span>
              <span class="mark-info-value">{{ markInfo.content || '—' }}</span>
            </div>
          </div>
          <div ref="stageEl" class="viewer-stage" @wheel.ctrl.prevent="zoomBy($event.deltaY < 0 ? 1.1 : 1 / 1.1)">
          <div
            v-if="currentImage"
            ref="canvasEl"
            class="viewer-canvas"
            :class="{ 'is-placing': markPlacing }"
            :style="{ width: `${zoom * 100}%` }"
            @click="onCanvasClick"
          >
            <img :src="currentImage.url" :alt="currentImage.fileName" draggable="false" />
            <!-- 標記圖層：位置用圖片相對座標（%），所以縮放時會跟著圖片上的同一個點；
                 沒有打開標記模式時（is-idle）仍可點標籤查看左上角資訊，但不能移動／縮放 -->
            <div class="mark-layer" :class="{ 'is-locked': viewing.locked, 'is-idle': !markPanelOpen }">
              <div
                v-for="mark in currentMarks"
                :key="mark.id"
                class="mark"
                :class="[
                  `mark--${mark.kind}`,
                  {
                    'is-selected': mark.id === selectedMarkId,
                    'is-dragging': mark.id === draggingMarkId,
                  },
                ]"
                :style="markStyle(mark)"
                :data-mark-id="mark.id"
                :data-mark-kind="mark.kind"
                :data-mark-x="mark.x"
                :data-mark-y="mark.y"
                :data-mark-scale="mark.scale"
                :data-mark-opacity="mark.opacity ?? 100"
                :data-mark-color="mark.color ?? ''"
                :data-mark-text-color="mark.textColor ?? ''"
                role="button"
                :tabindex="viewing.locked ? -1 : 0"
                :aria-label="markAria(mark)"
                :aria-pressed="mark.id === selectedMarkId"
                :aria-disabled="viewing.locked"
                @pointerdown="startMarkDrag($event, mark)"
                @click.stop="selectMark(mark)"
                @keydown.enter.prevent="selectMark(mark)"
                @keydown.space.prevent="selectMark(mark)"
                @keydown.delete.prevent="removeMark(mark)"
                @keydown.backspace.prevent="removeMark(mark)"
              >
                <!-- 標記本體：透明化只套在這一層，選取外框與縮放圓點不會跟著變透明 -->
                <span class="mark-body" :style="{ opacity: markOpacity(mark) }">
                  <span class="mark-label">{{ markLabelOf(mark) }}</span>
                </span>
                <span
                  v-if="mark.id === selectedMarkId && canEditMarks"
                  class="mark-resize"
                  :class="markResizeClass(mark)"
                  title="拖曳調整大小"
                  aria-hidden="true"
                  @pointerdown.stop.prevent="startMarkResize($event, mark)"
                >
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M8 16l8-8" />
                    <path d="M9 8h7v7" />
                  </svg>
                </span>
              </div>
            </div>
          </div>
          </div>
        </div>
        <div class="viewer-foot">
          <span class="hint hide-rwd">
            Ctrl + 滾輪也可以縮放｜一筆記錄可以放多張圖片，第三顆按鈕是「設為縮圖」
          </span>
          <span class="spacer" />
          <!-- 手機版才出現：標記按鈕在縮放按鈕的左邊、縮放按鈕在關閉的左邊 -->
          <button
            v-if="!viewing.locked"
            type="button"
            class="btn btn-icon mark-toggle"
            :class="{ 'is-active': markPanelOpen }"
            :aria-expanded="markPanelOpen"
            :aria-pressed="markPanelOpen"
            aria-label="標記"
            title="標記：選人物後在圖片上放標記，或加入文字"
            @click="toggleMarkPanel"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11z" />
              <circle cx="12" cy="10" r="2.5" />
            </svg>
          </button>
          <span class="zoom-group">
            <button type="button" class="btn btn-icon" aria-label="縮小" title="縮小" @click="zoomBy(1 / 1.25)">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.5" />
                <path d="M15.2 15.2 20 20" />
                <path d="M7.5 10.5h6" />
              </svg>
            </button>
            <button type="button" class="btn btn-icon" aria-label="放大" title="放大" @click="zoomBy(1.25)">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.5" />
                <path d="M15.2 15.2 20 20" />
                <path d="M10.5 7.5v6M7.5 10.5h6" />
              </svg>
            </button>
            <button type="button" class="btn btn-icon" @click="resetZoom">還原</button>
          </span>
          <button type="button" class="btn" @click="closeViewer()">關閉</button>
        </div>
      </div>
    </dialog>

    <!-- 受益人金額分配：從主頁受益人右邊的「更多」打開（精細微調每位受益人的金額） -->
    <dialog ref="splitDialogEl" class="dialog split-dialog" @close="onSplitDialogClosed">
      <div v-if="splitRecord" class="split-shell">
        <div class="split-head">
          <div class="split-head-text">
            <h3 class="split-title">分配金額</h3>
            <span class="split-sub" :title="splitRecord.fileName">{{ splitRecord.fileName }}</span>
          </div>
          <button
            type="button"
            class="btn btn-icon split-close"
            aria-label="關閉"
            title="關閉"
            @click="closeSplitDialog"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <!-- 上方一欄：即時顯示各個受益人的金額＋總和對不對 -->
        <div class="split-summary">
          <div class="split-pills">
            <span v-if="!splitSummaryPeople.length" class="split-pill is-zero">尚未選擇受益人</span>
            <span
              v-for="p in splitSummaryPeople"
              :key="p.id"
              class="split-pill"
              :class="{ 'is-zero': splitValidation.perPerson[p.id] == null }"
            >
              <span class="split-pill-name">{{ p.name }}</span>
              <b>{{ formatAmount(splitValidation.perPerson[p.id] ?? 0) }}</b>
            </span>
          </div>
          <div class="split-total-row">
            <span>已分配 <b>{{ formatAmount(splitValidation.total) }}</b></span>
            <span class="split-slash">/</span>
            <span>付款金額 <b>{{ Number(splitRecord.amount) > 0 ? formatAmount(Number(splitRecord.amount)) : '—' }}</b></span>
            <span class="split-badge" :class="splitStatus.kind">{{ splitStatus.text }}</span>
          </div>
        </div>

        <div ref="splitListEl" class="split-body">
          <div class="split-list-head">
            <span class="split-list-title">分配明細（{{ splitDraft.length }} 筆）</span>
            <div class="split-head-actions">
              <!-- 打開跟主頁同一個看圖頁面（不關閉分配頁面；關掉看圖後會回到分配頁面） -->
              <button
                type="button"
                class="btn btn-icon split-image-btn"
                :disabled="!splitRecord.url"
                :title="
                  splitRecord.url
                    ? imageCount(splitRecord) > 1
                      ? `這筆有 ${imageCount(splitRecord)} 張圖片`
                      : '看圖片'
                    : '這筆還沒有圖片'
                "
                @click="openViewerFromSplit"
              >
                {{ splitRecord.url ? '圖片' : '無圖' }}
                <svg
                  v-if="splitRecord.url && imageCount(splitRecord) > 1"
                  viewBox="0 0 24 24"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <rect x="9" y="3" width="12" height="12" rx="2" />
                  <path d="M15 21H5a2 2 0 0 1-2-2V9" />
                </svg>
              </button>
              <!-- ＋ 圖示：按一次就新增一列（受益人／金額／內容） -->
              <button
                type="button"
                class="btn btn-icon split-add-btn"
                aria-label="新增分配"
                title="新增分配"
                @click="addSplitRow"
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            </div>
          </div>

          <p v-if="!splitDraft.length" class="split-empty">按右上角 ＋ 新增一筆分配</p>

          <div
            v-for="(row, idx) in splitDraft"
            :key="row.id"
            class="split-row"
            :data-split-id="row.id"
            :class="{
              'has-error':
                splitRowInfo.get(row.id) &&
                !splitRowInfo.get(row.id).valid &&
                (row.amountText.trim() || row.beneficiaryIds.length),
            }"
          >
            <div class="split-benef">
              <button
                type="button"
                class="split-benef-btn"
                :class="{
                  open: row.open,
                  'is-missing': !row.beneficiaryIds.length && !!row.amountText.trim(),
                }"
                :aria-expanded="row.open"
                :aria-label="`第 ${idx + 1} 筆的受益人（可多選）`"
                @click="toggleSplitPicker(row)"
              >
                <span class="names" :class="{ placeholder: !row.beneficiaryIds.length }">
                  {{
                    row.beneficiaryIds.length
                      ? row.beneficiaryIds.map(splitPersonName).join('、')
                      : '選擇受益人'
                  }}
                </span>
                <svg class="chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
            </div>

            <div class="split-amount-wrap">
              <div class="split-amount-box">
                <input
                  v-model="row.amountText"
                  class="input split-amount-input"
                  :class="{
                    'is-invalid':
                      splitRowInfo.get(row.id) &&
                      !splitRowInfo.get(row.id).eval.ok &&
                      !!row.amountText.trim(),
                  }"
                  type="text"
                  inputmode="text"
                  autocomplete="off"
                  autocapitalize="off"
                  autocorrect="off"
                  spellcheck="false"
                  :maxlength="SPLIT_EXPR_MAX"
                  :placeholder="splitEmptyPlaceholder"
                  aria-label="金額（可用 + - * / 括號）"
                  title="金額：可以直接打數字，也可以用 + - * / 與括號計算"
                />
                <!-- 輸入框右手邊的小型清空按鈕 -->
                <button
                  type="button"
                  class="split-amount-clear"
                  :disabled="!row.amountText"
                  aria-label="清空金額"
                  title="清空金額"
                  @click="clearSplitAmount(row)"
                >
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
              <span
                v-if="splitShowCalc(row)"
                class="split-calc"
                :class="{ 'is-err': splitRowInfo.get(row.id) && !splitRowInfo.get(row.id).eval.ok }"
              >
                {{
                  splitRowInfo.get(row.id)?.eval.ok
                    ? `= ${formatAmount(splitRowInfo.get(row.id).eval.value)}`
                    : '格式錯誤'
                }}
              </span>
            </div>

            <div class="split-content-wrap">
              <input
                v-model="row.content"
                class="input split-content-input"
                type="text"
                :maxlength="SPLIT_CONTENT_MAX"
                placeholder="內容（例：午餐）"
                aria-label="內容"
              />
            </div>

            <button
              type="button"
              class="btn btn-icon btn-danger split-del"
              aria-label="刪除這筆分配"
              title="刪除這筆分配"
              @click="removeSplitRow(row)"
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 7h16" />
                <path d="M9 7V5h6v2" />
                <path d="M6 7l1 13h10l1-13" />
                <path d="M10 11v6M14 11v6" />
              </svg>
            </button>

            <!-- 受益人下拉（可多選）：點按鈕展開，勾選就會即時更新上方金額 -->
            <div v-if="row.open" class="split-benef-list">
              <label
                v-for="opt in splitRowOptions(row)"
                :key="opt.id"
                class="split-check"
                :class="{ on: row.beneficiaryIds.includes(opt.id) }"
              >
                <input
                  type="checkbox"
                  :checked="row.beneficiaryIds.includes(opt.id)"
                  @change="toggleSplitBeneficiary(row, opt.id)"
                />
                {{ opt.name }}
              </label>
              <span v-if="!splitRowOptions(row).length" class="split-no-option">這筆記錄還沒有受益人</span>
            </div>
          </div>
        </div>

        <div class="split-foot">
          <button type="button" class="btn" @click="closeSplitDialog">關閉</button>
          <button
            type="button"
            class="btn btn-primary"
            :class="{ 'is-busy': !splitValidation.matches }"
            :aria-disabled="!splitValidation.matches"
            title="總和要等於付款金額才能儲存"
            @click="saveSplits"
          >
            完成
          </button>
        </div>
      </div>
    </dialog>

    <!-- autofocus 放在對話框本身：不要讓瀏覽器自動聚焦名稱輸入框（手機會跳鍵盤） -->
    <dialog ref="personDialogEl" class="dialog" autofocus>
      <form @submit.prevent="savePerson">
        <h3 class="dialog-head">{{ draft.id ? '修改人物' : '新增人物' }}</h3>
        <div class="dialog-body">
          <p v-if="draft.id" class="usage-line">
            記錄使用：
            <strong>付款人 {{ personUsage(draft.id).payer }} 筆</strong>
            <span class="sep">·</span>
            <strong>受益人 {{ personUsage(draft.id).beneficiary }} 筆</strong>
          </p>
          <div class="field">
            <label for="person-name">名稱</label>
            <input
              id="person-name"
              v-model="draft.name"
              class="input"
              autocomplete="off"
              placeholder="例如：我自己、陳大文"
            />
          </div>
          <label class="checkbox">
            <input v-model="draft.isSelf" type="checkbox" />
            這是我自己（付款人預設選他）
          </label>
          <div class="field">
            <label for="person-aliases">別名（用逗號分隔，可以留空）</label>
            <input
              id="person-aliases"
              v-model="draft.aliasesText"
              class="input"
              autocomplete="off"
              placeholder="例如：vincent、餅"
            />
            <span class="hint">匯入時遇到這些寫法，會自動對到這個人。</span>
          </div>
          <p v-if="err" class="err">{{ err }}</p>

          <!-- 合併：把這個人併到另一位（記錄會一起改過去） -->
          <div v-if="draft.id && otherPersons.length" class="merge-box">
            <h4 class="merge-title">合併到另一位人物</h4>
            <p class="hint">
              記錄裡的付款人與受益人都會改成對方，「{{ draft.name }}」會變成別名，
              之後匯入同樣的寫法也會自動對上。
            </p>
            <div class="merge-row">
              <select v-model="mergeTargetId" class="input" aria-label="合併到">
                <option value="">請選擇要合併到誰</option>
                <option v-for="p in otherPersons" :key="p.id" :value="p.id">
                  {{ p.name }}{{ p.isSelf ? '（自己）' : '' }}
                </option>
              </select>
              <button
                type="button"
                class="btn btn-danger"
                :class="{ 'is-busy': !mergeTargetId }"
                :aria-disabled="!mergeTargetId"
                @click="mergeInto"
              >
                合併
              </button>
            </div>
          </div>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" @click="personDialogEl.close()">取消</button>
          <button type="submit" class="btn btn-primary">儲存</button>
        </div>
      </form>
    </dialog>

    <!-- QR CODE 傳輸：跟設定頁一樣是「另一個頁面」（由 view 切換、返回手勢可以退回），
         不是在內容上面蓋一層。decimen 的介面整份留在 DOM 裡（runtime 只綁一次），
         沒有開的時候只是藏起來，見 src/components/DecimenPanel.vue -->
  </div>

  <DecimenPanel
    :open="view === 'decimen'"
    ref="qrPanel"
    @received="onQrReceived"
    @foreign="onQrForeign"
    @close="closeQrPanel"
    @refresh="refreshQrPanel"
  />
</template>

<style scoped>
.page {
  max-width: 1080px;
  margin: 0 auto;
  padding: 28px 16px 72px;
}

/*
 * 傳輸頁是另一個頁面（DecimenPanel 是 .page 的兄弟節點，才能整片深色滿版）。
 * 這時候 .page 裡只剩對話框、沒有內容，把它的留白收掉才不會把面板往下推。
 */
.page.is-hidden {
  padding: 0;
  margin: 0;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}

.head-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.head h1 {
  font-size: 26px;
  letter-spacing: -0.02em;
}

.card {
  margin-bottom: 16px;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  box-shadow: var(--shadow);
}

.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.card-head h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  letter-spacing: 0.01em;
}

.card-head h2::before {
  content: '';
  width: 4px;
  height: 15px;
  border-radius: 2px;
  background: var(--accent);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 分頁管理：一列一個分頁，左邊切換、右邊動作 */
.sheet-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}

.sheet-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--bg);
}

.sheet-row.on {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.sheet-pick {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 120px;
  padding: 4px 2px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 550;
  text-align: left;
  cursor: pointer;
}

.sheet-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sheet-now {
  flex: none;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 11.5px;
  font-weight: 500;
}

.sheet-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

@media (max-width: 560px) {
  .sheet-actions .btn {
    flex: 1 1 auto;
  }
}

/* 「匯出與傳輸」：一張卡片裡放三種帶資料出去的方式 */
.io-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 14px;
}

.io-item {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--bg);
}

.io-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.io-head h3 {
  font-size: 14px;
  letter-spacing: 0;
}

.io-tag {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.6;
  white-space: nowrap;
}

/* 每一組裡面的段落自己抓間距（.hint 本身沒有下邊界） */
.io-item .hint + .hint {
  margin-top: 8px;
}

.io-item .head-actions {
  flex-wrap: wrap;
  margin-top: 10px;
}

@media (max-width: 560px) {
  .io-item {
    padding: 12px;
  }

  .io-item .head-actions .btn {
    flex: 1 1 auto;
  }
}

.inline-field {
  display: flex;
  align-items: center;
  gap: 6px;
}

.inline-field .input {
  width: auto;
  min-height: 34px;
}

.count {
  margin-left: 2px;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 12px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}

.people {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* ---------- 設定頁：可收合區塊、分類管理與資料統計 ---------- */
/* 設定頁：說明文字平常只有一行，點一下才展開（見 toggleHint） */
.view-settings .hint {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.view-settings .hint.open {
  white-space: normal;
  overflow: visible;
}

/* 設定頁「美麗卡片模式」切換開關 */
.display-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-top: 14px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}

.display-switch-text {
  min-width: 0;
}

.display-switch-text strong {
  display: block;
  font-size: 14px;
  color: var(--text);
}

.display-switch-text .hint {
  margin: 4px 0 0;
  white-space: normal;
  overflow: visible;
  line-height: 1.5;
}

.toggle-switch {
  flex: none;
  position: relative;
  width: 50px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: #d8dcd4;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s;
}

.toggle-switch.is-on {
  border-color: var(--accent);
  background: var(--accent);
}

.toggle-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
  transition: transform 0.2s;
}

.toggle-switch.is-on .toggle-knob {
  transform: translateX(22px);
}

/* 收合的小標籤（幾筆／幾個）不是說明文字，不要被截成一行 */
.view-settings .fold summary .count {
  flex: 0 0 auto;
}

.fold summary {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  list-style: none;
}

.fold summary::-webkit-details-marker {
  display: none;
}

.fold-title {
  font-size: 16px;
  font-weight: 640;
}

/* 收合指示：收起時指右邊，展開時指下面 */
.fold summary::after {
  content: '';
  margin-left: auto;
  width: 8px;
  height: 8px;
  border-right: 2px solid var(--muted);
  border-bottom: 2px solid var(--muted);
  transform: rotate(-45deg);
  transition: transform 0.15s;
}

.fold[open] summary::after {
  transform: rotate(45deg);
}

.fold-body {
  margin-top: 12px;
}

/* 匯出前檢查：欄位與群組裡的選項都一行一個（從上到下、不要並排） */
.rule-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.rule-name {
  flex: 0 0 auto;
  width: 72px;
  color: var(--muted);
  font-size: 13px;
}

.rule-row .input {
  flex: 0 0 auto;
  min-width: 0;
}

/* 檢查哪些欄位：一行一個勾選框 */
.field-picks {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}

.field-picks .checkbox {
  font-size: 14px;
}

/* 在 N選M 群組裡的欄位加一個小標記 */
.tag-in-group {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
}

/* 一個 N選M 群組 */
.rule-group {
  margin-bottom: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}

.rule-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.rule-group-title {
  font-size: 13px;
  font-weight: 650;
}

.rule-group-fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}

/* 「至少要填 N 個」的數字框窄一點 */
.rule-min {
  flex: 0 0 auto;
  width: 84px;
  min-width: 0;
}

.rule-group .rule-row {
  margin-bottom: 0;
}

/* 「這一組有 X 個欄位…」這一句自己一行（手機上不會擠在數字旁邊） */
.rule-group .rule-row .hint {
  flex: 1 0 100%;
}

.rule-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

/* 要檢查哪幾筆：一列一筆（序號＋檔名） */
.check-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 300px;
  overflow: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}

.check-item {
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}

.check-item .checkbox {
  width: 100%;
  min-width: 0;
}

.check-seq {
  flex: 0 0 auto;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.check-file {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}

.fold + .fold {
  margin-top: 10px;
}

.cat-add {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.cat-add .input {
  flex: 1 1 auto;
  min-width: 0;
}

.cat-add .btn {
  flex: 0 0 auto;
}

.cat-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.cat {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}

.cat-name {
  min-width: 0;
  overflow: hidden;
  padding: 4px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 14px;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.cat-name:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

.cat .btn-icon {
  flex: 0 0 auto;
  min-width: 36px;
  padding: 0 8px;
}

/* ---------- 普通文字模式：表格（同一列的資料不分行，太寬就橫向捲動） ---------- */
.plain-wrap {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}

.plain-tip {
  margin-bottom: 8px;
}

.plain-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  /* 同一列的資料不分行 */
  white-space: nowrap;
}

.plain-table th,
.plain-table td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}

.plain-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--surface);
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
}

.plain-table td {
  font-variant-numeric: tabular-nums;
}

/*
 * 表格裡的欄位格：不要圓角——選取時畫出來的外框是直的（方框），
 * 有圓角的話每一格的框會變成弧形，看起來像一排小按鈕。
 */
.plain-cell {
  border-radius: 0;
  cursor: pointer;
}

/*
 * 被點到的那一列：整列的外框亮起來（跟正常模式的卡片一樣）。
 * 用 inset 的 box-shadow 畫框，表格列（tr）在 Safari 上不吃 outline。
 * 顏色跟著「設定 → 顏色 → 選取顏色」（--pick，預設＝原本的綠色）。
 */
.plain-row.on td {
  background: var(--pick-soft);
  box-shadow: inset 0 2px 0 var(--pick), inset 0 -2px 0 var(--pick);
}

.plain-row.on td:first-child {
  box-shadow: inset 2px 0 0 var(--pick), inset 0 2px 0 var(--pick), inset 0 -2px 0 var(--pick);
}

.plain-row.on td:last-child {
  box-shadow: inset -2px 0 0 var(--pick), inset 0 2px 0 var(--pick), inset 0 -2px 0 var(--pick);
}

.plain-row.on .plain-seq {
  color: var(--pick);
  font-weight: 600;
}

/*
 * 還沒填完的那一列：框改成黃色（跟卡片一樣，顏色可在「設定 → 顏色」改）。
 * 放在 .on 後面、.locked 前面——鎖定的不用再填，所以鎖定色優先。
 */
.plain-row.needs td {
  box-shadow: inset 0 2px 0 var(--need), inset 0 -2px 0 var(--need);
}

.plain-row.needs td:first-child {
  box-shadow: inset 2px 0 0 var(--need), inset 0 2px 0 var(--need), inset 0 -2px 0 var(--need);
}

.plain-row.needs td:last-child {
  box-shadow: inset -2px 0 0 var(--need), inset 0 2px 0 var(--need), inset 0 -2px 0 var(--need);
}

.plain-row.needs .plain-seq {
  color: var(--need-dark);
  font-weight: 600;
}

.plain-row.needs.on td {
  background: var(--need-soft);
}

/* 已鎖定的那一列：框改成玫瑰色（跟卡片一樣），內容文字全部變灰，點下去只會問要不要解除 */
.plain-row.locked td {
  color: var(--muted);
  box-shadow: inset 0 2px 0 var(--lock), inset 0 -2px 0 var(--lock);
}

/* 鎖定時滑過去看起來像「不能改」，不要再用綠色騙人 */
.plain-row.locked .plain-cell:hover {
  background: var(--lock-soft);
  color: var(--muted);
}

.plain-row.locked td:first-child {
  box-shadow: inset 2px 0 0 var(--lock), inset 0 2px 0 var(--lock), inset 0 -2px 0 var(--lock);
}

.plain-row.locked td:last-child {
  box-shadow: inset -2px 0 0 var(--lock), inset 0 2px 0 var(--lock), inset 0 -2px 0 var(--lock);
}

.plain-row.locked.on td {
  background: var(--lock-soft);
}

.plain-row.locked .plain-seq {
  color: var(--lock-dark);
  font-weight: 600;
}

.plain-cell:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

/* 序號（來源-序號）：點一下可以重新命名來源，跟正常模式一樣 */
.plain-table td.plain-seq {
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}

.plain-table td.plain-seq:hover {
  color: var(--accent);
}

.plain-table td.plain-img {
  text-align: right;
}

.stat-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.stat-list li {
  display: flex;
  align-items: baseline;
  gap: 12px;
  font-size: 14px;
}

.stat-list span {
  color: var(--muted);
}

.stat-list strong {
  margin-left: auto;
  font-weight: 600;
  text-align: right;
}

/* 分享連結：輸入框 + 生成 + 複製 + 套用（手機上也要擠得進同一行，不換行） */
.apply-link-row {
  display: flex;
  flex-wrap: nowrap;
  gap: 6px;
}

.apply-link-row .input {
  flex: 1 1 auto;
  min-width: 0;
}

.apply-link-row .btn {
  flex: 0 0 auto;
  padding: 0 10px;
}

/* 三個按鈕都在同一行：手機上把左右內距縮小一點，輸入框才不會被擠到換行 */
@media (max-width: 560px) {
  .apply-link-row {
    gap: 5px;
  }

  .apply-link-row .btn {
    padding: 0 8px;
  }
}

/* ---------- 設定 → 顏色（三個用途共用一個選盤） ---------- */
.color-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 4px 0 14px;
}

.color-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.14s, background 0.14s;
}

.color-tab:hover {
  border-color: var(--accent);
}

/* 目前正在改的那一項：外框加深、底色淡淡帶一下 */
.color-tab.on {
  border-color: var(--text);
  background: var(--surface-2);
  box-shadow: inset 0 0 0 1px var(--text);
}

/* 每個選項前面一顆小球，直接看出它現在是什麼顏色 */
.color-tab-dot {
  width: 14px;
  height: 14px;
  border: 1px solid rgba(0, 0, 0, 0.18);
  border-radius: 50%;
}

.color-row {
  margin-top: 4px;
}

.swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.swatch {
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid rgba(0, 0, 0, 0.14);
  border-radius: 50%;
  cursor: pointer;
  transition: box-shadow 0.14s, transform 0.14s;
}

.swatch:hover {
  transform: scale(1.06);
}

/* 選到的那一個：外面再套一圈深色（用兩層 box-shadow 畫，不會影響版面） */
.swatch.on {
  box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--text);
}

.color-code-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.color-code {
  flex: 0 0 auto;
  width: 118px;
  font-variant-numeric: tabular-nums;
}

/* 現在顏色的預覽（色碼框右邊） */
.color-preview {
  width: 30px;
  height: 30px;
  border: 1px solid rgba(0, 0, 0, 0.14);
  border-radius: 50%;
}

.color-bad {
  color: var(--danger);
}

.apply-link-row code,
.card .hint code {
  padding: 1px 5px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--surface);
  font-size: 12px;
  word-break: break-all;
}

.person {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  transition: border-color 0.14s, background 0.14s;
}

.person:hover {
  border-color: var(--line-strong);
  background: var(--surface);
}

.avatar {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 14px;
  font-weight: 650;
}

.person-name {
  /* 固定寬度：名字長短不一樣時，「自己」「N 筆」的欄位才會對齊 */
  flex: 0 0 auto;
  width: 104px;
  min-width: 0;
  overflow: hidden;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/*
 * 標籤欄：固定寬度，每一列的標籤都從同一個位置開始。
 * 名字太長的用 … 收掉（滑過去看得到全名）。
 */
.person-meta {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  width: 158px;
  min-width: 0;
}

/* 「自己」的固定格子：沒有這個標籤時也留著同樣的寬度 */
.person-self {
  display: flex;
  flex: 0 0 auto;
  width: 46px;
}

.tag {
  flex: 0 0 auto;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
}

/* 有記錄用到的人物：不能刪除 */
.tag-used {
  background: var(--warn-soft);
  color: var(--warn);
  font-variant-numeric: tabular-nums;
}

.aliases {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface);
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.align {
  width: min(520px, calc(100vw - 32px));
}

.align-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  align-items: center;
  gap: 10px;
}

.align-name {
  overflow: hidden;
  padding: 8px 11px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.self-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.self-option {
  min-height: 40px;
  padding: 0 15px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--surface);
  font-size: 14px;
  cursor: pointer;
  transition: background 0.14s, border-color 0.14s, color 0.14s;
}

.self-option:hover {
  border-color: var(--muted);
}

.self-option.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.spacer {
  flex: 1;
}

.recs {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 長按貼上框（彈出視窗與貼上診斷都用這個） */
.paste-dialog {
  width: min(420px, calc(100vw - 32px));
}

/*
 * 字級刻意設 16px：iOS 對小於 16px 的輸入框會在對焦時把整頁放大。
 * 高度固定住，不會因為貼上內容而變形。
 */
.paste-box {
  margin: 12px 0;
  padding: 18px 14px;
  min-height: 96px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--muted);
  font-size: 16px;
  line-height: 1.5;
  text-align: center;
  cursor: text;
  overflow: hidden;
}

.paste-box img {
  max-width: 100%;
  max-height: 160px;
}

.paste-box:empty::before {
  content: '長按這裡 → 選「貼上」';
}

.paste-box:focus {
  border-color: var(--accent);
  color: var(--accent);
  outline: none;
}

/* 診斷輸出（可直接選取、複製） */
.diag-out {
  margin: 10px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
}

.ocr-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 14px;
  padding: 11px 13px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}

/* 辨識進度那一行：文字 + 跳過／停止按鈕 */
.ocr-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ocr-row .hint {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 「這一張」的百分比：跟後面的英文階段說明分開，數字用等寬字才不會一直跳動 */
.ocr-percent {
  color: var(--text);
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}

.ocr-stage {
  opacity: 0.75;
}

.ocr-track {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: #e6e8e2;
}

.ocr-fill {
  height: 100%;
  background-color: var(--accent);
  background-image: linear-gradient(
    45deg,
    rgba(255, 255, 255, 0.24) 25%,
    transparent 25%,
    transparent 50%,
    rgba(255, 255, 255, 0.24) 50%,
    rgba(255, 255, 255, 0.24) 75%,
    transparent 75%
  );
  background-size: 14px 14px;
  transition: width 0.25s ease;
  animation: ocr-stripes 0.7s linear infinite;
}

@keyframes ocr-stripes {
  to {
    background-position: 14px 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ocr-fill {
    animation: none;
  }
}

.viewer {
  width: min(860px, calc(100vw - 24px));
  /* 全頁都停用雙指縮放，看圖這個對話框是唯一的例外 */
  touch-action: pan-x pan-y pinch-zoom;
}

/*
 * 有對話框（看圖／更多／人物…）打開時，背景那一頁不要跟著捲動。
 * 這個規則要放在全域（style.css），這裡只留對話框自己的高度限制。
 */
.dialog {
  max-height: calc(100vh - 24px);
  max-height: calc(100dvh - 24px);
  overflow: auto;
  overscroll-behavior: contain;
}

.viewer-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
}

.viewer-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.zoom-group {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
}

/* 下面那一組縮放按鈕只有手機版才出現（桌機版用標題列那一組） */
.viewer-foot .zoom-group {
  display: none;
}

/* 標記按鈕：桌機版在標題列（縮放按鈕左邊），手機版在下面那一排（縮放按鈕左邊） */
.viewer-foot .mark-toggle {
  display: none;
}

.mark-toggle svg {
  display: block;
}

.mark-toggle.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-dark);
}

.zoom-value {
  min-width: 46px;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

/* 一筆記錄有幾張圖片時，標題旁邊顯示「2 / 3」 */
.img-counter {
  flex: none;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* 上一張／下一張與圖片管理那一排 */
.viewer-gal {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
}

/* 箭頭與垃圾桶圖示：跟文字按鈕一樣高，圖示自己置中 */
.gal-nav,
.gal-trash {
  padding: 0 9px;
}

.gal-nav svg,
.gal-trash svg {
  display: block;
}

.viewer-msg {
  margin: 0;
  padding: 7px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--muted);
  font-size: 13px;
}

/* ---------- 看圖標記：面板、標記、工具列 ---------- */
.mark-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid #dfe5d9;
  border-radius: 14px;
  background: linear-gradient(180deg, #ffffff 0%, #f6f8f3 100%);
  box-shadow: 0 10px 24px -18px rgba(24, 38, 26, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.9);
}

.mark-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

/* 第一行：人物（列出勾選）＋壓縮的文字輸入＋加入文字（同一行） */
.mark-row-main {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* 人物清單：一顆一顆像核取方塊的 chip，橫向排列；太多人時橫向捲動、不換行 */
.mark-people {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 2px 1px;
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}

.mark-people::-webkit-scrollbar {
  display: none;
}

.mark-person-chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  min-height: 34px;
  padding: 0 12px;
  border: 1px solid #d5dbcf;
  border-radius: 999px;
  background: #fff;
  color: var(--text);
  font-size: 13px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.14s, background 0.14s, color 0.14s, box-shadow 0.14s;
}

.mark-person-chip:hover {
  border-color: var(--muted);
}

/* 選取中：名字 chip 變主要色（沒有勾選框，只靠外框與底色顯示已選） */
.mark-person-chip.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-dark);
  font-weight: 650;
  box-shadow: 0 0 0 2px rgba(47, 111, 78, 0.12);
}

.mark-people-empty {
  color: var(--muted);
  font-size: 12.5px;
  white-space: nowrap;
}

/* 文字輸入框：平常隱藏（v-show），按 T+ 才展開並佔滿整行（人物名字同時收起來） */
.mark-text-input {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 5px 9px;
  border-color: #d5dbcf;
  border-radius: 10px;
  background: #fff;
  font-size: 14px;
  box-shadow: inset 0 1px 2px rgba(24, 38, 26, 0.04);
}

/* T+ 圖示：按一下展開文字輸入框；再按一下加入文字並收回去 */
/* T+ 圖示：按一下展開文字輸入框；再按一下加入文字並收回去。
   hover／按下／手機黏住的 hover 都維持綠底白圖示（不被全域 .btn:hover 的白底蓋掉） */
.mark-text-add,
.mark-panel .mark-text-add,
.mark-panel .mark-text-add:hover:not(:disabled),
.mark-panel .mark-text-add:active:not(:disabled),
.mark-panel .mark-text-add:focus-visible:not(:disabled) {
  flex: none;
  min-height: 36px;
  padding: 0 10px;
  gap: 5px;
  border-color: var(--accent);
  border-radius: 10px;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 3px 8px -2px rgba(47, 111, 78, 0.45);
}

.mark-panel .mark-text-add:hover:not(:disabled),
.mark-panel .mark-text-add:active:not(:disabled) {
  border-color: var(--accent-dark);
  background: var(--accent-dark);
  color: #fff;
}

.mark-panel .mark-text-add:active:not(:disabled) {
  transform: none;
  box-shadow: 0 1px 4px rgba(47, 111, 78, 0.4);
}

.mark-text-add svg,
.mark-panel .mark-text-add svg {
  display: block;
  color: #fff;
}

.mark-panel .btn {
  min-height: 36px;
}

/* 第四行：標記金額（人物／金額／備註／筆數），就放在調色盤正下方同一行 */
.mark-row-bill {
  gap: 6px;
  padding: 5px 6px;
  border: 1px solid #d9e4d4;
  border-radius: 12px;
  background: linear-gradient(180deg, #f4f8f1 0%, #eef4e9 100%);
}

.mark-bill-person {
  flex: 0 1 108px;
  min-width: 76px;
  min-height: 34px;
  padding: 4px 6px;
  background: #fff;
  font-size: 13px;
}

.mark-bill-amount {
  flex: 0 1 90px;
  min-width: 64px;
  min-height: 34px;
  padding: 4px 8px;
  background: #fff;
  font-size: 14px;
}

.mark-bill-note {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 34px;
  padding: 4px 8px;
  background: #fff;
  font-size: 13px;
}

.mark-bill-count {
  flex: none;
  padding: 0 6px;
  color: var(--accent-dark);
  font-size: 12px;
  font-weight: 650;
  white-space: nowrap;
}

/* 第二行工具列：透明化（1～100）＋放大／縮小／移除，放在一個內凹的膠囊底上 */
.mark-row-tools {
  gap: 6px;
  padding: 4px 6px;
  border: 1px solid #e2e7db;
  border-radius: 12px;
  background: #f1f4ed;
  transition: opacity 0.15s;
}

.mark-row-tools.is-idle {
  opacity: 0.62;
}

.mark-opacity-label {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding-left: 2px;
  color: var(--accent-dark);
  font-size: 12.5px;
  font-weight: 650;
  white-space: nowrap;
  cursor: pointer;
}

.mark-opacity-label svg {
  display: block;
}

.mark-opacity-range {
  flex: 1 1 70px;
  width: auto;
  min-width: 56px;
  height: 28px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}

.mark-opacity-range:disabled {
  opacity: 0.45;
  cursor: default;
}

.mark-opacity-num {
  flex: none;
  width: 48px;
  min-height: 32px;
  padding: 3px 4px;
  border-color: #d5dbcf;
  border-radius: 8px;
  background: #fff;
  color: var(--accent-dark);
  font-size: 14px;
  font-weight: 650;
  text-align: center;
  appearance: textfield;
  -moz-appearance: textfield;
}

.mark-opacity-num::-webkit-outer-spin-button,
.mark-opacity-num::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.mark-opacity-unit {
  flex: none;
  margin-left: -3px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
}

.mark-tool-btn {
  flex: none;
  min-height: 32px;
  padding: 0 8px;
  gap: 4px;
  border-color: transparent;
  border-radius: 9px;
  background: transparent;
  box-shadow: none;
  color: var(--text);
  font-size: 13px;
}

.mark-tool-btn:hover:not(:disabled) {
  border-color: #d5dbcf;
  background: #fff;
}

.mark-tool-btn.btn-danger {
  color: var(--danger);
}

.mark-tool-btn.btn-danger:hover:not(:disabled) {
  border-color: #ecc6c2;
  background: var(--danger-soft);
}

/* 第三行：顏色（標記底色／文字顏色，7 色＋自訂色） */
.mark-row-colors {
  gap: 8px;
  padding-top: 8px;
  border-top: 1px dashed #dfe5d9;
  transition: opacity 0.15s;
}

.mark-row-colors.is-idle {
  opacity: 0.62;
}

.mark-color-target {
  display: inline-flex;
  flex: none;
  padding: 2px;
  border: 1px solid #dfe5d9;
  border-radius: 999px;
  background: #eef2ea;
}

.mark-seg {
  min-height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  font-weight: 650;
  line-height: 1;
  cursor: pointer;
  transition: background 0.14s, color 0.14s, box-shadow 0.14s;
}

.mark-seg.on {
  background: #fff;
  color: var(--accent-dark);
  box-shadow: 0 1px 3px rgba(24, 38, 26, 0.18);
}

.mark-swatches {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.mark-swatch {
  position: relative;
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid rgba(24, 38, 26, 0.18);
  border-radius: 50%;
  background: var(--sw, #ccc);
  box-shadow: inset 0 1px 2px rgba(255, 255, 255, 0.35), 0 1px 2px rgba(24, 38, 26, 0.12);
  cursor: pointer;
  transition: transform 0.1s, box-shadow 0.12s;
}

.mark-swatch:hover {
  transform: scale(1.1);
}

.mark-swatch.on {
  box-shadow: 0 0 0 2px #fff, 0 0 0 4px var(--accent);
}

.mark-row-colors.is-idle .mark-swatch {
  cursor: default;
}

.mark-row-colors.is-idle .mark-swatch:hover {
  transform: none;
}

/* 自訂色：彩虹圈＋中間的 ＋；選了自訂色時中間換成目前的顏色 */
.mark-swatch-custom {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-color: rgba(24, 38, 26, 0.14);
  background: conic-gradient(from 0deg, #ff5f6d, #ffc371, #47e891, #36c5f0, #7b61ff, #ff5fc8, #ff5f6d);
  color: #fff;
}

.mark-swatch-custom svg {
  position: relative;
  z-index: 1;
  filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.45));
  pointer-events: none;
}

.mark-swatch-custom.is-custom {
  background: var(--sw, #888);
  color: #fff;
}

.mark-swatch-custom.is-busy {
  pointer-events: none;
}

.mark-color-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  opacity: 0;
  cursor: pointer;
}

.mark-color-input:disabled {
  cursor: default;
}

/* 桌機版：面板間距寬一點，人物勾選清單多一點空間 */
@media (min-width: 561px) {
  .mark-row-main {
    gap: 8px;
  }

  .mark-row-tools {
    gap: 8px;
    padding: 5px 8px;
  }

  .mark-swatch {
    width: 26px;
    height: 26px;
  }
}

/* 手機版（含加到主畫面的 PWA）：三行都擠在同一行、不換行；
   輸入框字級至少 16px（iOS 才不會自動放大，另有 style.css 全域規則把關） */
@media (max-width: 560px) {
  .mark-panel {
    padding: 8px;
    gap: 6px;
    border-radius: 12px;
  }

  .mark-row-main,
  .mark-row-tools {
    gap: 5px;
  }

  .mark-people {
    gap: 4px;
  }

  .mark-person-chip {
    min-height: 38px;
    padding: 0 11px;
    font-size: 13px;
  }

  .mark-text-input {
    min-height: 38px;
    padding: 5px 9px;
    font-size: 16px;
  }

  .mark-opacity-num {
    min-height: 34px;
    padding: 3px 2px;
    font-size: 16px;
  }

  .mark-panel .btn {
    min-height: 38px;
  }

  .mark-text-add {
    padding: 0 7px;
  }

  /* 標記金額輸入列：手機上字級維持 16px，避免 PWA 聚焦時自動放大 */
  .mark-row-bill {
    gap: 4px;
    padding: 4px;
  }

  .mark-bill-person,
  .mark-bill-amount,
  .mark-bill-note {
    min-height: 36px;
    padding: 3px 5px;
    font-size: 16px;
  }

  .mark-bill-person {
    flex-basis: 84px;
    min-width: 72px;
  }

  .mark-bill-amount {
    flex-basis: 68px;
    min-width: 62px;
  }

  .mark-bill-count {
    padding: 0 2px;
    font-size: 11px;
  }

  .mark-row-tools {
    padding: 3px 5px;
    gap: 4px;
  }

  .mark-opacity-num {
    width: 40px;
    min-height: 34px;
    padding: 3px 2px;
  }

  .mark-tool-btn {
    min-height: 34px;
    padding: 0 7px;
  }

  .mark-row-colors {
    gap: 6px;
    padding-top: 6px;
  }

  .mark-seg {
    min-height: 28px;
    padding: 0 8px;
  }

  .mark-swatches {
    justify-content: space-between;
    gap: 4px;
  }

  .mark-swatch {
    width: 22px;
    height: 22px;
  }
}

/* 面板開著時圖片區矮一點，整個看圖視窗才不會超出畫面 */
.viewer.is-annotating .viewer-stage {
  max-height: 56vh;
}

.viewer-stage-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.viewer-stage {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 68vh;
  overflow: auto;
  border-radius: var(--radius-sm);
  background: #eceee9;
  overscroll-behavior: contain;
  /* 全頁都停用雙指縮放，只有看圖這一區例外（單指捲動要留著） */
  touch-action: pan-x pan-y pinch-zoom;
}

/* 非標記模式點標籤：左上角純文字資訊卡（玻璃感白卡、不被圖片蓋住、不吃點擊） */
.mark-info-card {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 6;
  min-width: 150px;
  max-width: min(260px, calc(100% - 20px));
  padding: 10px 12px;
  border: 1px solid rgba(47, 111, 78, 0.18);
  border-left: 3px solid var(--accent);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.94);
  box-shadow: 0 6px 20px -6px rgba(24, 38, 26, 0.28);
  backdrop-filter: blur(8px);
  color: var(--ink);
  pointer-events: none;
  font-size: 13px;
  line-height: 1.45;
}

.mark-info-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 6px;
  margin-bottom: 6px;
  border-bottom: 1px solid rgba(24, 38, 26, 0.08);
}

.mark-info-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.9);
}

.mark-info-name {
  overflow: hidden;
  font-size: 14px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mark-info-kind {
  flex: none;
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-dark);
  font-size: 10.5px;
  font-weight: 650;
}

.mark-info-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-top: 3px;
}

.mark-info-label {
  flex: none;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
}

.mark-info-value {
  overflow: hidden;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* 圖片＋標記圖層：寬度跟著縮放（zoom）走，標記用 % 定位就會黏在圖片同一個點 */
.viewer-canvas {
  position: relative;
  margin: 0 auto;
  transition: width 0.12s ease;
}

.viewer-canvas.is-placing {
  cursor: crosshair;
}

.viewer-canvas img {
  display: block;
  width: 100%;
  height: auto;
  max-width: none;
  margin: 0;
  -webkit-user-drag: none;
  user-select: none;
}

/* 標記圖層本身不吃點擊（只有標記吃），才不會擋到「點圖片」 */
.mark-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

/* 鎖定時標記完全只能看；非標記模式（is-idle）可點標籤查看左上角資訊，但不能拖／縮放 */
.mark-layer.is-locked .mark,
.mark-layer.is-locked .mark * {
  pointer-events: none;
  cursor: default;
}

.mark-layer.is-idle:not(.is-locked) .mark {
  pointer-events: auto;
  cursor: pointer;
}

.mark-layer.is-idle .mark * {
  pointer-events: none;
}

.mark {
  position: absolute;
  display: inline-flex;
  border-radius: 999px;
  line-height: 1.25;
  font-weight: 650;
  transform: translate(-50%, -50%);
  pointer-events: auto;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  z-index: 2;
}

/* 標記本體：背景、邊框、文字都在這一層（透明化只套這一層，外框與圓點不跟著變透明）
   底色／文字顏色由 App.vue 的 markStyle 用 CSS 變數傳進來（使用者可在顏色列自己改） */
.mark-body {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.32em 0.72em;
  border: 2px solid #fff;
  border-radius: inherit;
  background: var(--mark-color, #2f6f4e);
  color: var(--mark-text-color, #ffffff);
  box-shadow: 0 2px 7px rgba(18, 22, 16, 0.32);
  white-space: nowrap;
}

.mark--text {
  border-radius: 0.55em;
}

.mark--text .mark-body {
  max-width: 11em;
  border-color: #fffdf0;
  box-shadow: 0 0 0 1px #d6c264, 0 2px 7px rgba(18, 22, 16, 0.28);
  text-align: center;
  white-space: normal;
  word-break: break-word;
}

.mark.is-selected {
  z-index: 4;
  box-shadow: 0 0 0 2px #fff, 0 0 0 4px var(--accent), 0 3px 10px rgba(18, 22, 16, 0.32);
}

.mark.is-dragging {
  cursor: grabbing;
}

/* 右下角的縮放圓點：拖它就可以把標記放大／縮小 */
.mark-resize {
  position: absolute;
  right: -10px;
  bottom: -10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 2px solid var(--accent);
  border-radius: 50%;
  background: #fff;
  color: var(--accent);
  box-shadow: 0 1px 5px rgba(18, 22, 16, 0.3);
  cursor: nwse-resize;
  touch-action: none;
  z-index: 6;
}

.mark-resize.is-left {
  right: auto;
  left: -10px;
}

.mark-resize.is-top {
  bottom: auto;
  top: -10px;
}

@media (pointer: coarse) {
  .mark-resize {
    width: 28px;
    height: 28px;
  }
}

.viewer-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

/* ---------- 更多對話框 ---------- */
.more-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line);
  font-weight: 600;
}

/* 「更多」裡的改名欄位 */
.more-rename {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 12px;
}

.more-rename .lbl {
  font-size: 12.5px;
  color: var(--muted);
}

.more-rename-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}

.more-rename-row .input {
  min-width: 0;
}

.more-rename-row .btn {
  white-space: nowrap;
}

.more-seq {
  flex: none;
  padding: 2px 8px;
  border: 1px dashed var(--line-strong);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 12px;
}

.more-file {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.more-state {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}

/* 已鎖定：跟卡片一樣的玫瑰色，一眼看出現在是什麼狀態 */
.more-state-locked {
  border-color: var(--lock);
  background: var(--lock-soft);
  color: var(--lock-dark);
}

.more-lock,
.more-delete {
  width: 100%;
}

/* 刪除排在最後、跟鎖定分開一點，才不會按錯 */
.more-delete {
  margin-top: 2px;
}

.alert {
  margin: 0 0 14px;
  padding: 10px 12px;
  border: 1px solid var(--danger);
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 14px;
}

.notice {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 12px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--muted);
  font-size: 13px;
}

.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}

@media (max-width: 560px) {
  /* 手機版：訊息文字與「知道了」各自固定位置，不會隨文字長短走位 */
  .notice {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .notice .link {
    align-self: flex-end;
  }

  .page {
    padding: 18px 12px calc(56px + env(safe-area-inset-bottom));
  }

  .head h1 {
    font-size: 21px;
  }

  /* 設定頁：返回鍵放在左上角（標題在它右邊），而且整條固定在畫面上方不會捲走 */
  .head-settings {
    position: sticky;
    top: 0;
    z-index: 20;
    /* 左右貼齊螢幕、往上貼齊頂端（.page 在手機是 18px／12px 的 padding） */
    margin: -18px -12px 14px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--line);
    background: var(--bg);
    align-items: center;
    justify-content: flex-start;
    gap: 10px;
  }

  .head-settings h1 {
    font-size: 20px;
  }

  .head-settings .hint {
    font-size: 12px;
  }

  .head-settings .head-btns {
    order: -1;
    width: auto;
  }

  .head-settings .head-btns .btn {
    flex: 0 0 auto;
  }

  /* iOS 風格的返回：沒有框線，主色文字＋「‹」 */
  .head-settings .back-btn {
    min-height: 30px;
    padding: 0;
    border: 0;
    background: none;
    box-shadow: none;
    color: var(--accent);
    font-size: 16px;
    font-weight: 550;
  }

  .head-settings .back-btn:hover:not(:disabled),
  .head-settings .back-btn:active:not(:disabled) {
    border: 0;
    background: none;
    box-shadow: none;
    color: var(--accent-dark);
  }

  .head-settings .back-btn:active:not(:disabled) {
    opacity: 0.5;
    transform: none;
  }

  .back-chevron {
    margin-right: 1px;
  }

  .card {
    padding: 14px;
  }

  .card-head {
    align-items: stretch;
  }

  .card-head h2 {
    flex: 1 0 100%;
  }

  /* 人物那一列例外：標題與「新增人物」同一行，按鈕靠在最右邊 */
  .card-head-inline {
    align-items: center;
  }

  .card-head-inline h2 {
    flex: 0 1 auto;
  }

  .card-head-inline .btn {
    flex: 0 0 auto;
    margin-left: auto;
  }

  /* 記錄由下往上排：陣列最後一筆（最新、序號最大）顯示在最上面 */
  .recs {
    flex-direction: column-reverse;
  }

  /*
   * 滑到「幣別／新增／貼上／上傳」那一列離開畫面時（.is-flush，見 watchPayBar）：
   * 付款記錄那張卡片整張消失（框、白底、陰影全部變透明），只留下每一筆記錄，
   * 記錄清單同時往左右各擴 15px（卡片的 14px 內距 ＋ 1px 卡片框），記錄就填滿
   * 卡片原本的寬度、直接落在頁面底色上。滑回來就還原（0.25 秒過渡）。
   * :has(.recs) 是為了普通文字模式（表格）不受影響——那裡沒有記錄卡片。
   */
  .card-records:has(.recs) {
    transition: background-color 0.25s ease, border-color 0.25s ease, box-shadow 0.25s ease;
  }

  .card-records.is-flush:has(.recs) {
    border-color: transparent;
    background-color: transparent;
    box-shadow: none;
  }

  .card-records .recs {
    transition: margin 0.25s ease;
  }

  .card-records.is-flush .recs {
    margin-left: -15px;
    margin-right: -15px;
  }

  .head-actions {
    justify-content: space-between;
    width: 100%;
  }

  .head-btns {
    width: 100%;
  }

  .head-btns .btn {
    flex: 1;
  }

  .person {
    flex-wrap: nowrap;
    gap: 6px;
    /* 右邊留 12px：按鈕不會貼著卡片的邊線（以前是 10px，這裡多給一點） */
    padding: 8px 12px;
  }

  .person .avatar,
  .person .btn {
    flex: 0 0 auto;
  }

  /*
   * 手機版也固定欄寬（「自己」「N 筆」的標籤才會上下對齊），
   * 但每一欄都要縮小，不然整列會超過卡片寬度、把「刪除」擠到邊線上。
   */
  .person .avatar {
    width: 26px;
    height: 26px;
    font-size: 13px;
  }

  .person-name {
    flex: 0 0 auto;
    width: 66px;
  }

  .person-meta {
    width: 96px;
    gap: 4px;
  }

  .person-self {
    width: 40px;
  }

  .person .tag {
    padding: 2px 6px;
    font-size: 11px;
  }

  .person .btn {
    min-height: 30px;
    padding: 0 8px;
  }

  .inline-field {
    flex: 1;
  }

  /* 手機版：縮放按鈕改到最下面、排在「關閉」的左邊 */
  .viewer-foot {
    flex-wrap: wrap;
  }

  .viewer-foot .hint {
    flex: 1 0 100%;
  }

  .viewer-foot .zoom-group {
    display: flex;
  }

  .viewer-bar .zoom-group {
    display: none;
  }

  /* 手機版：標記按鈕改到最下面、排在縮放按鈕的左邊 */
  .viewer-bar .mark-toggle {
    display: none;
  }

  .viewer-foot .mark-toggle {
    display: inline-flex;
  }

  /* 手機／PWA 看圖：對話框固定大小（一般看圖與標記模式完全一致），
     下方保留約 5mm（20px）外圍空間，不貼齊畫面底部；圖片區自己吃掉剩下的高度 */
  .viewer[open] {
    display: flex;
    flex-direction: column;
    height: calc(100vh - 24px);
    height: calc(100dvh - 24px);
    max-height: calc(100vh - 24px);
    max-height: calc(100dvh - 24px);
    margin: 4px auto 20px;
    overflow: hidden;
  }

  .viewer-body {
    flex: 1 1 auto;
    min-height: 0;
    padding: 4px 8px 0;
    gap: 6px;
  }

  .viewer-stage {
    flex: 1 1 auto;
    min-height: 0;
    max-height: none;
  }
}

/* ---------- 受益人金額分配對話框（splits） ---------- */
.split-dialog {
  width: min(680px, calc(100vw - 20px));
  padding: 0;
  overflow: hidden;
}

.split-dialog[open] {
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 24px);
  max-height: calc(100dvh - 24px);
}

.split-shell {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  width: 100%;
}

.split-head {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  padding: 14px 16px 10px;
}

.split-head-text {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.split-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.split-sub {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.split-close {
  flex: none;
  padding: 0 9px;
}

/* 上方一欄：各受益人金額＋總和狀態（不跟著列表捲動） */
.split-summary {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, #f8faf6 0%, #f2f5ef 100%);
}

.split-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.split-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border: 1px solid #dbe3d5;
  border-radius: 999px;
  background: #fff;
  font-size: 13px;
  line-height: 1.4;
}

.split-pill b {
  color: var(--accent-dark);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.split-pill.is-zero b {
  color: var(--muted);
}

.split-total-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 13px;
}

.split-total-row b {
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.split-slash {
  opacity: 0.5;
}

.split-badge {
  margin-left: auto;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 650;
  white-space: nowrap;
}

.split-badge.ok {
  background: var(--accent-soft);
  color: var(--accent-dark);
}

.split-badge.warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.split-badge.err {
  background: var(--danger-soft);
  color: var(--danger);
}

.split-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  padding: 12px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.split-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.split-list-title {
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
}

/* 右上角兩顆按鈕：看圖片（跟主頁的「圖片」按鈕一樣）在左、＋ 在右 */
.split-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.split-image-btn {
  min-height: 38px;
  padding: 0 11px;
  gap: 4px;
  font-size: 13px;
}

.split-image-btn svg {
  display: block;
}

.split-image-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

/* 「＋」新增分配： hover／按下／手機黏住的 hover 都維持綠底白圖示，
   不會被全域 .btn:hover（白底）蓋掉而讓圖示變白看不見 */
.split-dialog .split-add-btn,
.split-dialog .split-add-btn:hover:not(:disabled),
.split-dialog .split-add-btn:active:not(:disabled),
.split-dialog .split-add-btn:focus-visible:not(:disabled) {
  border-color: var(--accent);
  border-radius: 11px;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 3px 10px -2px rgba(47, 111, 78, 0.5);
}

.split-dialog .split-add-btn {
  width: 38px;
  padding: 0;
}

.split-dialog .split-add-btn:hover:not(:disabled),
.split-dialog .split-add-btn:active:not(:disabled) {
  border-color: var(--accent-dark);
  background: var(--accent-dark);
  color: #fff;
}

.split-dialog .split-add-btn:active:not(:disabled) {
  transform: none;
  box-shadow: 0 1px 4px rgba(47, 111, 78, 0.4);
}

.split-dialog .split-add-btn svg {
  display: block;
  color: #fff;
}

.split-empty {
  margin: 0;
  padding: 20px 14px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}

/* 一列分配：手機是「受益人＋金額／內容」兩排，桌機一排 */
.split-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 112px auto;
  grid-template-areas:
    'ben amount del'
    'content content del'
    'list list list';
  align-items: start;
  gap: 6px 8px;
  padding: 9px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: #fff;
  box-shadow: var(--shadow-sm);
  transition: border-color 0.14s, box-shadow 0.14s;
}

.split-row.has-error {
  border-color: #e6c9b4;
  box-shadow: 0 0 0 2px rgba(224, 138, 30, 0.08);
}

@media (min-width: 561px) {
  .split-row {
    grid-template-columns: minmax(150px, 210px) 136px minmax(0, 1fr) auto;
    grid-template-areas:
      'ben amount content del'
      'list list list list';
    gap: 8px;
    padding: 10px;
  }
}

.split-benef {
  grid-area: ben;
  min-width: 0;
}

.split-benef-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 38px;
  padding: 6px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: #fff;
  font-size: 13.5px;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s, box-shadow 0.14s;
}

.split-benef-btn:hover {
  border-color: var(--muted);
}

.split-benef-btn.open {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.split-benef-btn.is-missing {
  border-color: var(--warn);
  box-shadow: 0 0 0 2px var(--warn-soft);
}

.split-benef-btn .names {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.split-benef-btn .names.placeholder {
  color: var(--muted);
  font-weight: 500;
}

.split-benef-btn .chev {
  flex: none;
  color: var(--muted);
  transition: transform 0.15s;
}

.split-benef-btn.open .chev {
  transform: rotate(180deg);
}

.split-amount-wrap {
  display: flex;
  grid-area: amount;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

/* 金額輸入框＋右邊內嵌的小型清空按鈕 */
.split-amount-box {
  position: relative;
  display: block;
  min-width: 0;
}

.split-amount-input {
  width: 100%;
  min-height: 38px;
  padding: 6px 32px 6px 9px;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

/* 空白金額欄的灰色 placeholder：即時提示尚差多少（例如 300） */
.split-amount-input::placeholder {
  color: #98a29d;
  opacity: 1;
  font-weight: 600;
}

.split-amount-clear {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.split-amount-clear svg {
  display: block;
}

.split-amount-clear:hover:not(:disabled) {
  background: var(--danger-soft);
  color: var(--danger);
}

.split-amount-clear:disabled {
  opacity: 0.3;
  cursor: default;
}

@media (pointer: coarse) {
  .split-amount-clear {
    width: 30px;
    height: 30px;
  }
}

.split-amount-input.is-invalid {
  border-color: var(--danger);
  box-shadow: 0 0 0 2px var(--danger-soft);
}

.split-calc {
  overflow: hidden;
  padding-left: 2px;
  color: var(--accent-dark);
  font-size: 11.5px;
  font-weight: 650;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.split-calc.is-err {
  color: var(--danger);
}

.split-content-wrap {
  grid-area: content;
  min-width: 0;
}

.split-content-input {
  width: 100%;
  min-height: 38px;
  padding: 6px 9px;
  font-size: 14px;
}

.split-del {
  grid-area: del;
  align-self: center;
  width: 36px;
  min-height: 36px;
  padding: 0;
}

/* 受益人下拉（可多選）：展開在列的下方，勾選即時更新 */
.split-benef-list {
  display: flex;
  grid-area: list;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 2px;
}

.split-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 10px 4px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-2);
  font-size: 13px;
  cursor: pointer;
  user-select: none;
}

.split-check input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--accent);
}

.split-check.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-dark);
  font-weight: 600;
}

.split-no-option {
  color: var(--muted);
  font-size: 12.5px;
}

.split-foot {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 16px 14px;
  border-top: 1px solid var(--line);
  background: var(--surface);
}

.split-foot .btn {
  min-width: 86px;
}

@media (max-width: 560px) {
  .split-head {
    padding: 12px 12px 8px;
  }

  .split-summary {
    padding: 9px 12px;
  }

  .split-body {
    padding: 10px 12px;
  }

  .split-foot {
    padding: 9px 12px 12px;
  }

  .split-amount-input,
  .split-content-input {
    font-size: 16px;
  }

  .split-del {
    width: 38px;
    min-height: 38px;
  }
}

/* ---------- 設定頁：看圖標記預設 ---------- */
.mark-defaults {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 10px;
}

.mark-default-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.mark-default-label {
  flex: none;
  min-width: 44px;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 650;
  white-space: nowrap;
}

.mark-default-row .mark-opacity-range {
  flex: 1 1 140px;
  max-width: 320px;
}

.mark-default-row .mark-swatches {
  flex: 1 1 auto;
  justify-content: flex-start;
  gap: 6px;
}

.mark-default-preview {
  display: inline-flex;
  align-items: center;
  padding: 4px 12px;
  border: 2px solid #fff;
  border-radius: 999px;
  box-shadow: 0 0 0 1px rgba(24, 38, 26, 0.15), 0 2px 6px rgba(24, 38, 26, 0.18);
  font-size: 13px;
  font-weight: 650;
  line-height: 1.25;
}
</style>
