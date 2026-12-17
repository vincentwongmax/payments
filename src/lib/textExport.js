/*
 * 只匯出文字（不含圖片）。Tab 分隔，第一行是欄位名稱，
 * 直接貼到 Excel / Google 試算表就會自動分欄。
 * 純函式，方便測試。
 *
 * 有「受益人金額分配（splits）」的記錄：匯出時分開成多筆——
 *   每一位受益人的金額各一列（付錢人自己那一列省略），備注帶上原始備注與分配內容，
 *   方便對回原本那一筆；沒有分配的記錄照舊一列。
 */
import { exportSplitRows, formatAmount, splitExportNote } from './splits.js'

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
 */
export function recordCells(records, persons) {
  const byId = new Map((persons ?? []).map((p) => [p.id, p.name]))
  const nameOf = (id) => byId.get(id) ?? ''

  return (records ?? []).map((r) => {
    const beneficiaries = sortNames((r?.beneficiaryIds ?? []).map(nameOf))
    return [
      cell(nameOf(r?.payerId)),
      cell(beneficiaries.join(',')),
      cell(r?.amount),
      cell(r?.note),
      cell(r?.paidAtText),
    ]
  })
}

/**
 * 把記錄轉成文字表。
 * 沒有分配：付錢人＝付款人的名字；受益人＝多個名字用逗號接起來（依名字排序）；錢＝付款金額。
 * 有分配：拆成多列（每位受益人一列，付錢人自己省略），錢＝那位受益人的金額，
 *         備注＝原始備注｜分配內容，付款時間不變。
 */
export function recordsToText(records, persons) {
  const lines = [TEXT_COLUMNS.join('\t')]
  const byId = new Map((persons ?? []).map((p) => [p.id, p.name]))
  const nameOf = (id) => byId.get(id) ?? ''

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
    const payerName = nameOf(r?.payerId)
    for (const row of exportSplitRows(r)) {
      lines.push(
        [
          cell(payerName),
          cell(nameOf(row.personId)),
          cell(formatAmount(row.amount)),
          cell(splitExportNote(r?.note, row.content)),
          cell(r?.paidAtText),
        ].join('\t'),
      )
    }
  }
  return lines.join('\n')
}
