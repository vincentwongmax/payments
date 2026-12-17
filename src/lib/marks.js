/*
 * 看圖頁的標記：人物標記（跟著某一位人物）與文字標記（自己輸入的其他文字）。
 *
 * 位置用「圖片的相對座標」存（x、y 都是 0～1），大小用倍率（scale）存，
 * 所以不管看圖放大到幾倍、換多大的螢幕、關掉再打開，標記都會停在圖片的同一個位置。
 * 這裡只放純邏輯（不碰瀏覽器 API），方便測試。
 */
import { uid } from './util.js'

export const PERSON_MARK = 'person'
export const TEXT_MARK = 'text'
export const MARK_TEXT_MAX = 60
export const MIN_MARK_SCALE = 0.5
export const MAX_MARK_SCALE = 6
export const DEFAULT_MARK_SCALE = 1
/* 透明化：1（幾乎全透明）～100（完全不透明），預設 100 */
export const MIN_MARK_OPACITY = 1
export const MAX_MARK_OPACITY = 100
export const DEFAULT_MARK_OPACITY = 100

/* 人物標記的顏色盤：同一個人物永遠拿到同一個顏色（用人物 id 算，跟順序無關） */
export const MARK_COLORS = [
  '#2f6f4e',
  '#2563c9',
  '#b8432f',
  '#7a3fb0',
  '#b82e6b',
  '#0e7490',
  '#a15c07',
  '#475569',
  '#8a4b1f',
  '#3f51b5',
]

/* 顏色選擇盤（7 色＋自訂）：標記底色與文字顏色共用 */
export const PICKER_COLORS = [
  '#ffffff',
  '#1f2937',
  '#d64545',
  '#e08a1e',
  '#2f8f5b',
  '#2f6fdc',
  '#8b5cf6',
]
/* 預設顏色：文字標記是淡黃底深色字；人物標記是人物色＋白字 */
export const DEFAULT_TEXT_BG = '#fff7cc'
export const DEFAULT_TEXT_COLOR = '#3d3200'
export const DEFAULT_PERSON_TEXT_COLOR = '#ffffff'
/* 新標記的預設外觀（可在設定頁「看圖標記預設」修改）：55% 透明、紅底白字 */
export const DEFAULT_NEW_MARK_OPACITY = 55
export const DEFAULT_NEW_MARK_COLOR = '#d64545'
export const DEFAULT_NEW_MARK_TEXT_COLOR = '#ffffff'

const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
const round = (n, digits) => Number(n.toFixed(digits))

/** 色碼整理成 #rrggbb（也收 3 碼 #abc）；不是色碼就回傳空字串 */
export function normalizeHexColor(value) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? '').trim())
  if (!m) return ''
  const hex =
    m[1].length === 3
      ? m[1]
          .split('')
          .map((c) => c + c)
          .join('')
      : m[1]
  return `#${hex.toLowerCase()}`
}

/** 標記在圖片上的相對座標：限制在 0～1（圖片範圍內），留 4 位小數 */
export function clampMarkCoord(value) {
  const n = Number(value)
  return round(clamp(Number.isFinite(n) ? n : 0.5, 0, 1), 4)
}

/** 標記的大小倍率：限制在 0.5～6 倍 */
export function clampMarkScale(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MARK_SCALE
  return round(clamp(n, MIN_MARK_SCALE, MAX_MARK_SCALE), 3)
}

/** 透明化（1～100）：壞值或沒有設定就當成 100（完全不透明） */
export function clampMarkOpacity(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_MARK_OPACITY
  return Math.round(clamp(n, MIN_MARK_OPACITY, MAX_MARK_OPACITY))
}

/** 把設定頁存下來的「新標記預設外觀」整理乾淨；缺值或壞值回到預設（55%、紅底、白字） */
export function normalizeMarkDefaults(raw) {
  const opacity = raw?.opacity === '' || raw?.opacity == null ? NaN : Number(raw.opacity)
  return {
    opacity: Number.isFinite(opacity) ? clampMarkOpacity(opacity) : DEFAULT_NEW_MARK_OPACITY,
    color: normalizeHexColor(raw?.color) || DEFAULT_NEW_MARK_COLOR,
    textColor: normalizeHexColor(raw?.textColor) || DEFAULT_NEW_MARK_TEXT_COLOR,
  }
}

/** 這個人物用哪個顏色（同一 id 永遠一樣） */
export function markColorFor(personId) {
  const key = String(personId ?? '')
  let hash = 0
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return MARK_COLORS[hash % MARK_COLORS.length]
}

/** 把從本機或備份讀進來的標記整理成乾淨的格式；壞資料回傳 null 丟掉 */
export function normalizeMark(raw) {
  if (!raw || typeof raw !== 'object') return null
  const kind =
    raw.kind === PERSON_MARK ? PERSON_MARK : raw.kind === TEXT_MARK ? TEXT_MARK : null
  if (!kind) return null

  const text = String(raw.text ?? '')
    .trim()
    .slice(0, MARK_TEXT_MAX)
  if (kind === TEXT_MARK && !text) return null

  const personId = kind === PERSON_MARK ? String(raw.personId ?? '') : ''
  const personName = kind === PERSON_MARK ? String(raw.personName ?? '').trim().slice(0, 40) : ''
  if (kind === PERSON_MARK && !personId && !personName) return null

  const isPerson = kind === PERSON_MARK
  /* 標記底色：人物標記預設跟著人物、文字標記預設淡黃色；使用者可以自己換 */
  const color =
    normalizeHexColor(raw.color) ||
    (isPerson ? markColorFor(personId || personName) : DEFAULT_TEXT_BG)
  /* 文字顏色：人物標記預設白色、文字標記預設深咖啡色 */
  const textColor =
    normalizeHexColor(raw.textColor) ||
    (isPerson ? DEFAULT_PERSON_TEXT_COLOR : DEFAULT_TEXT_COLOR)

  return {
    id: String(raw.id || uid()),
    kind,
    personId,
    personName,
    color,
    textColor,
    text,
    x: clampMarkCoord(raw.x),
    y: clampMarkCoord(raw.y),
    scale: clampMarkScale(raw.scale),
    opacity: clampMarkOpacity(raw.opacity ?? DEFAULT_MARK_OPACITY),
  }
}

/** 一整排標記的正規化（順便補上重複的 id） */
export function normalizeMarks(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const mark = normalizeMark(raw)
    if (!mark) continue
    if (seen.has(mark.id)) mark.id = uid()
    seen.add(mark.id)
    out.push(mark)
  }
  return out
}

/** 新增一個人物標記（放在圖片的 x、y 相對位置） */
export function createPersonMark(person, x, y, id = uid()) {
  return normalizeMark({
    id,
    kind: PERSON_MARK,
    personId: person?.id ?? '',
    personName: person?.name ?? '',
    color: markColorFor(person?.id ?? person?.name ?? ''),
    textColor: DEFAULT_PERSON_TEXT_COLOR,
    x,
    y,
    scale: DEFAULT_MARK_SCALE,
  })
}

/** 新增一個文字標記 */
export function createTextMark(text, x, y, id = uid()) {
  return normalizeMark({
    id,
    kind: TEXT_MARK,
    text,
    color: DEFAULT_TEXT_BG,
    textColor: DEFAULT_TEXT_COLOR,
    x,
    y,
    scale: DEFAULT_MARK_SCALE,
  })
}

/** 拖曳移動：dx、dy 是螢幕位移，除以圖片實際顯示的寬高換成相對座標 */
export function moveMarkBy(mark, startX, startY, dx, dy, width, height) {
  if (!mark || !(width > 0) || !(height > 0)) return mark
  mark.x = clampMarkCoord(startX + dx / width)
  mark.y = clampMarkCoord(startY + dy / height)
  return mark
}

/** 按「−／＋」：倍率乘上一個倍數 */
export function scaleMarkByFactor(mark, factor) {
  if (!mark) return mark
  mark.scale = clampMarkScale((mark.scale || DEFAULT_MARK_SCALE) * factor)
  return mark
}

/** 透明化：直接設定標記的透明度（1～100） */
export function setMarkOpacity(mark, value) {
  if (!mark) return mark
  mark.opacity = clampMarkOpacity(value)
  return mark
}

/**
 * 改標記的顏色：target = 'mark' 改標記底色、'text' 改文字顏色。
 * 只收 #rgb／#rrggbb 色碼，其他值忽略。
 */
export function setMarkColor(mark, value, target = 'mark') {
  if (!mark) return mark
  const hex = normalizeHexColor(value)
  if (!hex) return mark
  if (target === 'text') mark.textColor = hex
  else mark.color = hex
  return mark
}

/** 拖曳右下角圓點：依「手指到標記中心的距離」和起始距離的比例換算倍率 */
export function scaleMarkFromDistance(mark, startScale, startDist, dist) {
  if (!mark || !(startDist > 0) || !(dist > 0)) return mark
  mark.scale = clampMarkScale(startScale * (dist / startDist))
  return mark
}

/** 文字標記在畫面上顯示的內容（人物標記的名字會即時查人物清單，見 App.vue） */
export function markLabel(mark, persons = []) {
  if (!mark) return ''
  if (mark.kind === PERSON_MARK) {
    const hit = (persons ?? []).find((p) => p.id === mark.personId)
    return hit?.name || mark.personName || '人物'
  }
  return mark.text
}
