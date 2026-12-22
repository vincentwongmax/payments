/*
 * 只匯出文字（不含圖片）。Tab 分隔，第一行是欄位名稱，
 * 直接貼到 Excel / Google 試算表就會自動分欄。
 * 純函式，方便測試。
 *
 * 有「受益人金額分配（splits）」的記錄：匯出時分開成多筆，但同一位受益人在
 * 多筆分配列的金額會合併成「一位受益人一列」（付錢人自己那一列省略），
 * 備注帶上原始備注、份額加總、內容項目與 3 位隨機碼（標示同一筆記錄來源）。
 * 沒有分配的記錄照舊一列。
 */
import {
  beneficiaryTotals,
  exportSplitRows,
  formatAmount,
  randomShareCode,
  splitExportNote,
  splitTotal,
} from './splits.js'

export const TEXT_COLUMNS = ['付錢人', '受益人', '錢', '備注', '付款時間']

/* 欄位裡不能有 Tab 或換行，不然欄位會跑掉 */
const cell = (value) =>
  String(value ?? '')
    .replace(/[\t\r\n]+/g, ' ')
    .trim()

const sortNames = (names) =>
  [...new Set(names.filter(Boolean))].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))

/**
 * 每一筆記錄的 5 個欄位值（付錢人／受益人／錢／備注／付款時間）。
 * 「普通文字模式」的表格用這一份（一筆一列）；匯出文字另外走 recordsToText（有分配會拆成多列）。
 * 有分配金額時，受益人欄顯示「名字(金額)」，例如 Ben(100),Patrick(200),Vincent(300)，
 * 錢欄顯示分配總額。
 */
export function recordCells(records, persons) {
  const byId = new Map((persons ?? []).map((p) => [p.id, p.name]))
  const nameOf = (id) => byId.get(id) ?? ''

  return (records ?? []).map((r) => {
    const ids = [...new Set(r?.beneficiaryIds ?? [])].filter(Boolean)
    const sorted = ids
      .map((id) => ({ id, name: nameOf(id) }))
      .filter((p) => p.name)
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    const splits = Array.isArray(r?.splits) ? r.splits : []
    if (splits.length) {
      const totals = beneficiaryTotals(splits)
      const beneficiaries = sorted.map((p) => `${p.name}(${formatAmount(totals[p.id] ?? 0)})`)
      return [
        cell(nameOf(r?.payerId)),
        cell(beneficiaries.join(',')),
        cell(formatAmount(splitTotal(splits))),
        cell(r?.note),
        cell(r?.paidAtText),
      ]
    }
    return [
      cell(nameOf(r?.payerId)),
      cell(sorted.map((p) => p.name).join(',')),
      cell(r?.amount),
      cell(r?.note),
      cell(r?.paidAtText),
    ]
  })
}

/** 產生同一批匯出裡不重複的 3 位代碼（正常情況用亂數；測試可注入固定產生器） */
function nextShareCode(makeCode, used) {
  let code = String(makeCode() ?? '').toUpperCase()
  for (let tries = 0; tries < 30 && (!/^[A-Z]{3}$/.test(code) || used.has(code)); tries++) {
    code = String(makeCode() ?? '').toUpperCase()
  }
  if (!/^[A-Z]{3}$/.test(code)) code = randomShareCode()
  if (!used.has(code)) return code
  /* 真的撞碼（例如注入的固定產生器）：改最後一個字母，保證同一批匯出不重複 */
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  for (let i = 0; i < 26; i++) {
    const alt = `${code.slice(0, 2)}${letters[i]}`
    if (!used.has(alt)) return alt
  }
  return code
}

/**
 * 把記錄轉成文字表。
 * 沒有分配：付錢人＝付款人的名字；受益人＝多個名字用逗號接起來（依名字排序）；錢＝付款金額。
 * 有分配：每位受益人合併成一列（付錢人自己省略），錢＝合併後的金額，
 *         備注＝原備注{份額+份額} {內容+內容}{代碼 第幾筆/總筆數}，付款時間不變。
 */
export function recordsToText(records, persons, makeCode = randomShareCode) {
  const lines = [TEXT_COLUMNS.join('\t')]
  const byId = new Map((persons ?? []).map((p) => [p.id, p.name]))
  const nameOf = (id) => byId.get(id) ?? ''
  const usedCodes = new Set()

  for (const r of records ?? []) {
    const splits = Array.isArray(r?.splits) ? r.splits : []
    if (!splits.length) {
      const beneficiaries = sortNames((r?.beneficiaryIds ?? []).map(nameOf))
      lines.push(
        [
          cell(nameOf(r?.payerId)),
          cell(beneficiaries.join(',')),
          cell(r?.amount),
          cell(r?.note),
          cell(r?.paidAtText),
        ].join('\t'),
      )
      continue
    }
    const rows = exportSplitRows(r)
    if (!rows.length) continue
    const payerName = nameOf(r?.payerId)
    const code = nextShareCode(makeCode, usedCodes)
    usedCodes.add(code)
    rows.forEach((row, index) => {
      lines.push(
        [
          cell(payerName),
          cell(nameOf(row.personId)),
          cell(formatAmount(row.amount)),
          cell(splitExportNote(r?.note, row.parts, code, index + 1, rows.length)),
          cell(r?.paidAtText),
        ].join('\t'),
      )
    })
  }
  return lines.join('\n')
}
