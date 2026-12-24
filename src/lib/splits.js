/*
 * 受益人金額分配（splits）
 *
 * 每一列：{ id, beneficiaryIds: [...], amountText: '100+50', amount: 150, content: '...' }
 *   - 金額輸入框支援 + - * / 與括號（也接受全形括號、× ÷ −），存檔時記下算出來的金額
 *   - 一列選了多位受益人時，這一列的金額平分給他們（每人四捨五入到小數 2 位，例：20/3 → 6.67）
 *   - 所有列的金額總和一定要等於記錄的付款金額
 *   - 匯出文字時，同一位受益人的多筆分配合併成一列，付錢人自己那一筆省略
 * 這裡只放純邏輯（不碰瀏覽器 API），方便測試。
 */
import { uid } from './util.js'

export const SPLIT_CONTENT_MAX = 60
export const SPLIT_EXPR_MAX = 80
export const SPLIT_AMOUNT_MAX = 1e9

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
export const toCents = (n) => Math.round((Number(n) || 0) * 100)

/** 顯示用金額：去掉多餘的 0（50.50 → 50.5、90.00 → 90、33.33 → 33.33） */
export function formatAmount(value) {
  const n = round2(Number(value) || 0)
  if (!Number.isFinite(n)) return '0'
  return String(Number(n.toFixed(2)))
}

/* 運算式：把全形符號換成半形、去掉千分位逗號 */
function normalizeExprText(text) {
  return String(text ?? '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/[×✕✖]/g, '*')
    .replace(/[÷／]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/＋/g, '+')
    .replace(/[，,]/g, '')
}

/**
 * 計算金額輸入框的運算式（支援 + - * / 與括號）。
 * 回傳 { ok, value, error }：value 四捨五入到小數 2 位；失敗時 ok=false。
 */
export function evalAmountExpression(text) {
  const src = normalizeExprText(text).trim()
  if (!src) return { ok: false, value: 0, error: 'empty' }
  let i = 0
  let error = ''
  const fail = (code) => {
    if (!error) error = code
    return NaN
  }
  const skip = () => {
    while (i < src.length && /\s/.test(src[i])) i++
  }

  function parseExpr() {
    let value = parseTerm()
    for (;;) {
      skip()
      const c = src[i]
      if (c !== '+' && c !== '-') break
      i++
      const right = parseTerm()
      value = c === '+' ? value + right : value - right
    }
    return value
  }

  function parseTerm() {
    let value = parseUnary()
    for (;;) {
      skip()
      const c = src[i]
      if (c !== '*' && c !== '/') break
      i++
      const right = parseUnary()
      if (c === '*') value *= right
      else {
        if (right === 0) return fail('divide-by-zero')
        value /= right
      }
    }
    return value
  }

  function parseUnary() {
    skip()
    const c = src[i]
    if (c === '+') {
      i++
      return parseUnary()
    }
    if (c === '-') {
      i++
      return -parseUnary()
    }
    return parsePrimary()
  }

  function parsePrimary() {
    skip()
    const c = src[i]
    if (c === '(') {
      i++
      const value = parseExpr()
      skip()
      if (src[i] !== ')') return fail('paren')
      i++
      return value
    }
    const start = i
    while (i < src.length && /[0-9.]/.test(src[i])) i++
    if (i === start) return fail('syntax')
    const raw = src.slice(start, i)
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return fail('number')
    return Number(raw)
  }

  const value = parseExpr()
  skip()
  if (error) return { ok: false, value: 0, error }
  if (i < src.length) return { ok: false, value: 0, error: 'syntax' }
  if (!Number.isFinite(value)) return { ok: false, value: 0, error: 'number' }
  if (Math.abs(value) > SPLIT_AMOUNT_MAX) return { ok: false, value: 0, error: 'too-big' }
  return { ok: true, value: round2(value), error: '' }
}

/** 把一列分配整理成乾淨的格式；沒有受益人、金額不是有效數字就丟掉（回傳 null，負數也接受） */
export function normalizeSplit(raw) {
  if (!raw || typeof raw !== 'object') return null
  const beneficiaryIds = [
    ...new Set(
      (Array.isArray(raw.beneficiaryIds) ? raw.beneficiaryIds : [])
        .map((v) => String(v ?? ''))
        .filter(Boolean),
    ),
  ]
  if (!beneficiaryIds.length) return null

  const amountText = String(raw.amountText ?? '')
    .trim()
    .slice(0, SPLIT_EXPR_MAX)
  let amount = Number(raw.amount)
  if (!Number.isFinite(amount)) {
    const ev = evalAmountExpression(amountText)
    if (!ev.ok) return null
    amount = ev.value
  }
  /* 金額允許負數（折扣／調整），不限制只能輸入正數 */
  if (!Number.isFinite(amount)) return null
  amount = round2(amount)

  const billMarkId = String(raw.billMarkId ?? '').trim()
  const billPersonId = String(raw.billPersonId ?? '').trim()
  return {
    id: String(raw.id || uid()),
    beneficiaryIds,
    amountText: amountText || formatAmount(amount),
    amount,
    content: String(raw.content ?? '')
      .trim()
      .slice(0, SPLIT_CONTENT_MAX),
    ...(billMarkId ? { billMarkId } : {}),
    ...(billPersonId ? { billPersonId } : {}),
  }
}

/** 一整排分配的正規化（順便補上重複的 id） */
export function normalizeSplits(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const split = normalizeSplit(raw)
    if (!split) continue
    if (seen.has(split.id)) split.id = uid()
    seen.add(split.id)
    out.push(split)
  }
  return out
}

/**
 * 未完成的分配草稿（關掉分配頁面時保留）：保留每一列的原始輸入（包含還沒填好的列），
 * 讓使用者可以來回修改；格式跟正式分配列一樣，只是不驗證、不丟掉壞資料。
 */
export function normalizeSplitDraftRows(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    let id = String(raw.id || uid())
    if (seen.has(id)) id = uid()
    seen.add(id)
    const beneficiaryIds = [
      ...new Set(
        (Array.isArray(raw.beneficiaryIds) ? raw.beneficiaryIds : [])
          .map((v) => String(v ?? ''))
          .filter(Boolean),
      ),
    ]
    /* billMarkId／billPersonId：這一列是由看圖標記的金額輸入自動產生。
       用 mark.id 區分同一人物的多次標記，保留這兩個欄位才能把金額／備註讀回輸入列。 */
    const billMarkId = String(raw.billMarkId ?? '').trim()
    const billPersonId = String(raw.billPersonId ?? '').trim()
    out.push({
      id,
      beneficiaryIds,
      amountText: String(raw.amountText ?? '').slice(0, SPLIT_EXPR_MAX),
      content: String(raw.content ?? '').slice(0, SPLIT_CONTENT_MAX),
      ...(billMarkId ? { billMarkId } : {}),
      ...(billPersonId ? { billPersonId } : {}),
    })
  }
  return out
}

/** 把通過驗證的草稿列轉成正式分配（只留下有效列） */
export function splitsFromDraftRows(rows) {
  const out = []
  for (const row of rows ?? []) {
    const ev = evalAmountExpression(row?.amountText)
    if (!ev.ok) continue
    const split = normalizeSplit({
      id: row?.id,
      beneficiaryIds: row?.beneficiaryIds,
      amountText: String(row?.amountText ?? '').trim(),
      amount: ev.ok ? ev.value : 0,
      content: row?.content,
      billMarkId: row?.billMarkId,
      billPersonId: row?.billPersonId,
    })
    if (split) out.push(split)
  }
  return out
}

/** 一列選了多位受益人時，把這一列的金額平分給他們（每人四捨五入到小數 2 位，例：20/3 → 6.67） */
export function splitRowShares(split) {
  const ids = [...new Set(split?.beneficiaryIds ?? [])]
  const amount = round2(Number(split?.amount) || 0)
  if (!ids.length || !Number.isFinite(amount)) return []
  const share = round2(amount / ids.length)
  return ids.map((personId) => ({ personId, amount: share }))
}

/** 每位受益人的合計金額：{ [personId]: 金額 } */
export function beneficiaryTotals(splits) {
  const cents = new Map()
  for (const split of splits ?? []) {
    for (const share of splitRowShares(split)) {
      cents.set(share.personId, (cents.get(share.personId) ?? 0) + toCents(share.amount))
    }
  }
  const out = {}
  for (const [id, value] of cents) out[id] = value / 100
  return out
}

/** 所有列的金額總和 */
export function splitTotal(splits) {
  return (splits ?? []).reduce((sum, s) => sum + toCents(s?.amount), 0) / 100
}

/** 主頁「付了多少錢」的字串 → 目標金額（沒有或不是數字就 0） */
export function targetAmount(amount) {
  const n = Number(String(amount ?? '').trim())
  return Number.isFinite(n) && n > 0 ? round2(n) : 0
}

/**
 * 檢查分配草稿（對話框即時用）：
 * rows: [{ id, beneficiaryIds, amountText, content }]
 * 回傳每一列的運算結果、合計、每位受益人的金額、差額與是否可以儲存。
 */
export function validateSplitDraft(rows, amount) {
  const target = targetAmount(amount)
  const list = []
  let totalCents = 0
  let allValid = true
  const perCents = new Map()
  for (const row of rows ?? []) {
    const ev = evalAmountExpression(row?.amountText)
    const hasAmount = ev.ok
    const valid = hasAmount && (row?.beneficiaryIds?.length ?? 0) > 0
    if (!valid) allValid = false
    /* 合計／誤差金額：只要金額算得出來就先算進去（即使受益人名單還沒填好），
       這樣「有列沒填好」時顯示的誤差金額才跟畫面上打的數字一致 */
    if (hasAmount) {
      totalCents += toCents(ev.value)
      if (valid) {
        for (const share of splitRowShares({ beneficiaryIds: row.beneficiaryIds, amount: ev.value })) {
          perCents.set(share.personId, (perCents.get(share.personId) ?? 0) + toCents(share.amount))
        }
      }
    }
    list.push({ ...row, eval: ev, valid })
  }
  const total = totalCents / 100
  const diff = round2(total - target)
  const perPerson = {}
  for (const [id, value] of perCents) perPerson[id] = value / 100
  const matches = allValid && Math.abs(diff) < 0.005
  return { target, rows: list, total, diff, perPerson, allValid, matches }
}

/** 第一次打開分配：先幫每位受益人平均填好（總和一定等於付款金額），使用者再微調 */
export function equalSplitRows(amount, personIds) {
  const ids = [...new Set(personIds ?? [])]
  if (!ids.length) return []
  const cents = toCents(targetAmount(amount))
  if (cents <= 0) {
    return ids.map((id) => ({ id: uid(), beneficiaryIds: [id], amountText: '', content: '' }))
  }
  const base = Math.floor(cents / ids.length)
  let rem = cents - base * ids.length
  return ids.map((id) => {
    const extra = rem > 0 ? 1 : 0
    if (rem > 0) rem -= 1
    const share = (base + extra) / 100
    return { id: uid(), beneficiaryIds: [id], amountText: formatAmount(share), content: '' }
  })
}

/**
 * 匯出文字用：把同一位受益人在多筆分配列的金額合併成「每位受益人一列」
 * （一張單同一個受益人只會有一筆記錄）。付錢人自己那一列省略。
 * parts 是這位受益人在各分配列的份額（金額＋內容），用來產生備注裡的
 * {20+6.67} 與 {B物品+D物品}。
 */
export function exportSplitRows(record) {
  const payerId = record?.payerId ?? ''
  const order = []
  const map = new Map()
  for (const split of record?.splits ?? []) {
    for (const share of splitRowShares(split)) {
      if (payerId && share.personId === payerId) continue
      let entry = map.get(share.personId)
      if (!entry) {
        entry = { personId: share.personId, cents: 0, parts: [] }
        map.set(share.personId, entry)
        order.push(entry)
      }
      entry.cents += toCents(share.amount)
      entry.parts.push({ amount: share.amount, content: split.content ?? '' })
    }
  }
  return order.map((e) => ({ personId: e.personId, amount: e.cents / 100, parts: e.parts }))
}

/** 系統產生的 3 位隨機碼（A–Z），用來標示同一筆記錄來源 */
export function randomShareCode() {
  return Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('')
}

/**
 * 合併後的匯出備注：原始備注{份額加總} {內容項目}{代碼 第幾筆/總筆數}
 * 例：廢水{20+6.67} {B物品+D物品}{ABC1/2}
 */
export function splitExportNote(note, parts, code = '', index = 1, total = 1) {
  const base = String(note ?? '').trim()
  const list = Array.isArray(parts) ? parts : []
  const shares = list.map((p) => formatAmount(p.amount)).join('+')
  const items = [...new Set(list.map((p) => String(p.content ?? '').trim()).filter(Boolean))].join('+')
  let out = `${base}{${shares}}`
  if (items) out += ` {${items}}`
  if (code) out += `{${code}${index}/${total}}`
  return out
}

/** 主頁受益人變動時：把已經不是受益人的分配列清掉（整列沒人就整列刪除） */
export function pruneSplits(splits, allowedIds) {
  const allowed = new Set(allowedIds ?? [])
  const out = []
  for (const split of splits ?? []) {
    const ids = (split?.beneficiaryIds ?? []).filter((id) => allowed.has(id))
    if (!ids.length) continue
    out.push({ ...split, beneficiaryIds: ids })
  }
  return out
}

/** 合併人物／匯入對齊人物：把分配列裡的人物 id 換成對齊後的 id */
export function remapSplitPersons(splits, idMap) {
  return (splits ?? []).map((split) => ({
    ...split,
    beneficiaryIds: [...new Set((split?.beneficiaryIds ?? []).map((id) => idMap.get(id) ?? id))],
  }))
}
