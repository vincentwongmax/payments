/* 純邏輯自我檢查：node test/run.js */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import {
  extFromMime,
  fileToStored,
  fitScale,
  isHeic,
  parseExifTime,
  sniffImageType,
  storedToFile,
} from '../src/lib/image.js'
import {
  extractHeights,
  mergeParsed,
  parsePaymentText,
  pickDate,
  pickDefaultAmount,
} from '../src/lib/ocr.js'
import {
  buildShareQuery,
  labelBySource,
  parseShareParams,
  relativeTime,
  safeFileNamePart,
  searchFromText,
  shareLinkKey,
  toAmountText,
} from '../src/lib/util.js'
import {
  DEFAULT_NOTE_CATEGORIES,
  keepNoteCategories,
  moveNoteCategory,
  noteKey,
  normalizeNoteCategories,
  removeNoteCategory,
  renameNoteCategory,
  seedNoteCategories,
} from '../src/lib/notes.js'
import { recordCells, recordsToText } from '../src/lib/textExport.js'
import {
  beneficiaryText,
  missingPersonIds,
  personNameSnapshot,
  recordsUsingPerson,
  restoreMissingPersons,
} from '../src/lib/persons.js'
import { md5Hex } from '../src/lib/md5.js'
import { scopeCss, scopeSelector } from '../src/decimen/scopeCss.js'
import { datePart, imageExportName, uniqueExportName } from '../src/lib/imageExport.js'
import { crc32, zipStore } from '../src/lib/zip.js'
import { fromBackup, isBackupFile, mergeRecords, remapRecords, resolvePersons, sheetsFromBackup, toBackup, toBackupSheet } from '../src/lib/backup.js'
import {
  cleanSheetName,
  makeSheet,
  nextSheetSeq,
  sheetCardTitle,
  sheetOf,
  sortSheets,
  uniqueSheetName,
} from '../src/lib/sheets.js'
import {
  DEFAULT_EXPORT_RULES,
  FIELD_KEYS,
  describeRules,
  findIncomplete,
  groupLabel,
  incompleteMessage,
  missingFieldKeys,
  missingFields,
  normalizeRules,
} from '../src/lib/validate.js'
import {
  findImageOwner,
  imageCount,
  imageHashes,
  MAIN_ID,
  promoteImage,
  recordImages,
  removeImage,
} from '../src/lib/images.js'
import {
  clampMarkOpacity,
  createPersonMark,
  createTextMark,
  DEFAULT_MARK_OPACITY,
  DEFAULT_NEW_MARK_COLOR,
  DEFAULT_NEW_MARK_OPACITY,
  DEFAULT_NEW_MARK_TEXT_COLOR,
  DEFAULT_TEXT_BG,
  DEFAULT_TEXT_COLOR,
  DEFAULT_PERSON_TEXT_COLOR,
  MARK_COLORS,
  MARK_TEXT_MAX,
  markColorFor,
  markLabel,
  MAX_MARK_OPACITY,
  MAX_MARK_SCALE,
  MIN_MARK_OPACITY,
  MIN_MARK_SCALE,
  moveMarkBy,
  normalizeHexColor,
  normalizeMark,
  normalizeMarkDefaults,
  normalizeMarks,
  PERSON_MARK,
  PICKER_COLORS,
  scaleMarkByFactor,
  scaleMarkFromDistance,
  setMarkColor,
  setMarkOpacity,
  TEXT_MARK,
} from '../src/lib/marks.js'
import {
  beneficiaryTotals,
  equalSplitRows,
  evalAmountExpression,
  exportSplitRows,
  formatAmount,
  normalizeSplit,
  normalizeSplitDraftRows,
  normalizeSplits,
  pruneSplits,
  randomShareCode,
  remapSplitPersons,
  splitExportNote,
  splitRowShares,
  splitTotal,
  splitsFromDraftRows,
  targetAmount,
  validateSplitDraft,
} from '../src/lib/splits.js'

/* ---------- 建立一張帶 EXIF 的假 JPEG ---------- */
function buildJpeg({ ifdDateTime, originalDateTime }) {
  const tiff = new DataView(new ArrayBuffer(96))
  const LE = true
  tiff.setUint16(0, 0x4949, LE) // 'II' little-endian
  tiff.setUint16(2, 42, LE)
  tiff.setUint32(4, 8, LE) // IFD0 位置
  tiff.setUint16(8, 2, LE) // IFD0 兩個欄位
  tiff.setUint16(10, 0x0132, LE) // DateTime
  tiff.setUint16(12, 2, LE)
  tiff.setUint32(14, 20, LE)
  tiff.setUint32(18, 38, LE)
  tiff.setUint16(22, 0x8769, LE) // Exif IFD 指標
  tiff.setUint16(24, 4, LE)
  tiff.setUint32(26, 1, LE)
  tiff.setUint32(30, 58, LE)
  tiff.setUint32(34, 0, LE)
  tiff.setUint16(58, 1, LE) // Exif IFD：一個欄位
  tiff.setUint16(60, 0x9003, LE) // DateTimeOriginal
  tiff.setUint16(62, 2, LE)
  tiff.setUint32(64, 20, LE)
  tiff.setUint32(68, 76, LE)
  tiff.setUint32(72, 0, LE)
  const writeText = (at, text) => {
    for (let i = 0; i < text.length; i++) tiff.setUint8(at + i, text.charCodeAt(i))
  }
  writeText(38, ifdDateTime)
  writeText(76, originalDateTime)

  const payload = new Uint8Array(6 + 96)
  payload.set([0x45, 0x78, 0x69, 0x66, 0, 0], 0) // "Exif\0\0"
  payload.set(new Uint8Array(tiff.buffer), 6)

  const jpeg = new Uint8Array(6 + payload.length + 2)
  jpeg.set([0xff, 0xd8], 0)
  jpeg.set([0xff, 0xe1], 2)
  new DataView(jpeg.buffer).setUint16(4, 2 + payload.length, false)
  jpeg.set(payload, 6)
  jpeg.set([0xff, 0xd9], 6 + payload.length)
  return jpeg.buffer
}

const jpeg = buildJpeg({
  ifdDateTime: '2020:01:01 00:00:00\0',
  originalDateTime: '2024:03:05 14:22:33\0',
})
assert.equal(parseExifTime(jpeg), new Date(2024, 2, 5, 14, 22, 33).getTime())

/* 沒有 Exif 的 JPEG */
assert.equal(parseExifTime(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer), 0)
/* PNG 不是 JPEG */
assert.equal(parseExifTime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).buffer), 0)
/* 亂數不應該爆掉 */
assert.equal(parseExifTime(new Uint8Array(64).buffer), 0)

/* ---------- OCR 文字解析 ---------- */
const alipay = `賬單詳情
付款金額
¥ 128.50
商戶名稱：某某餐廳
付款時間 2024-03-05 14:22:33
付款方式 餘額
交易號 2024030522001234567`

const alipayResult = parsePaymentText(alipay)
assert.equal(alipayResult.amounts.length, 1, '19 位交易號不該被當成金額')
assert.equal(alipayResult.amounts[0].currency, 'CNY')
assert.equal(alipayResult.amounts[0].value, 128.5)
assert.equal(pickDate(alipayResult.dates), new Date(2024, 2, 5, 14, 22, 33).getTime())

/* 同一張圖多個幣別，各自要抓對 */
const macau = `消費金額 MOP 88.00
CNY 79.60
交易日期 2024/03/05 14:22`
const macauResult = parsePaymentText(macau)
const mop = macauResult.amounts.find((a) => a.currency === 'MOP')
const cny = macauResult.amounts.find((a) => a.currency === 'CNY')
assert.equal(mop?.value, 88)
assert.equal(cny?.value, 79.6)
assert.equal(pickDate(macauResult.dates), new Date(2024, 2, 5, 14, 22).getTime())
assert.equal(pickDefaultAmount(macauResult.amounts, 'CNY').value, 79.6)
assert.equal(pickDefaultAmount(macauResult.amounts, 'MOP').value, 88)

/* 中文日期、含千分位、幣別未標示 */
const chinese = `支付成功
金額：1,234.56 元
2024年3月5日 14:22`
const chineseResult = parsePaymentText(chinese)
assert.equal(chineseResult.amounts.length, 1)
assert.equal(chineseResult.amounts[0].value, 1234.56)
assert.equal(chineseResult.amounts[0].currency, '')
assert.equal(pickDate(chineseResult.dates), new Date(2024, 2, 5, 14, 22).getTime())

/* ---------- 真實截圖的 OCR 文字（含 OCR 插入的空格） ---------- */

/* 云闪付：20 位凭证号與信用卡末四碼曾被誤判成金額 */
const yunflash = `一 半 239.93
优惠 信息 云 闪 付 支 付 满 5 元 随机 立 减 -#0.07
当前 状态 交易 成 功
订单 金额 ¥240.00
付款 方式 中 银 信用 卡 [9668]
订单 时 间 2026.9.12 09:44:21
交易 流水 号 20260912094421T07999
付款 凭证 号 70260912350934479451`
const yun = parsePaymentText(yunflash)
assert.equal(yun.amounts[0].value, 240, '應該優先選「订单金额」')
assert.equal(yun.amounts[0].currency, 'CNY')
assert.equal(yun.amounts[0].labeled, true, '中文之間有空格也要認得「金 额」')
assert.ok(!yun.amounts.some((a) => a.value === 9668), '信用卡末四碼不該是金額')
assert.ok(!yun.amounts.some((a) => a.value >= 1e7), '流水號不該是金額')
assert.equal(pickDate(yun.dates), new Date(2026, 8, 12, 9, 44, 21).getTime())

/* 微信账单：54 是「积分」不是金額，28 位訂單號也不是 */
const wechat = `支付 时 间 2026-09-12 13:24:26
商品 褒 明 收 钱 码 收 款
支付 奖励 已 领取 54 积 分 >
订 单 号 2026091223001447561421506993
商家 订单 号 17891906627802375647565`
const wx = parsePaymentText(wechat)
assert.equal(wx.amounts.length, 0, '積分與單號都不該被當成金額')

/* 澳門雙幣別：卡片、百分比、匯率都不該混進來 */
const macauCard = `mor 192.74
MOP 192.74 (CNY 158.00)
[EZR CNY 1 = MOP 1.21990000
付款 方式 151% R17 (CBEF9)(2535)
付款 时 间 2026-09-12 20:49:58
交易 编号 2026091220495375439708`
const mc = parsePaymentText(macauCard)
assert.equal(mc.amounts.find((a) => a.currency === 'MOP')?.value, 192.74)
assert.equal(mc.amounts.find((a) => a.currency === 'CNY')?.value, 158)
for (const bad of [151, 17, 2535, 9, 1.21]) {
  assert.ok(!mc.amounts.some((a) => a.value === bad), `${bad} 不該是金額`)
}

/* ---------- 字級：大字才是實際付款金額 ---------- */
const fakeTesseract = {
  blocks: [
    {
      paragraphs: [
        {
          lines: [
            {
              words: [
                {
                  text: '订单 金额 ¥240.00',
                  bbox: { x0: 0, y0: 200, x1: 300, y1: 232 },
                  symbols: [
                    { text: '2', bbox: { x0: 0, y0: 200, x1: 16, y1: 232 } },
                    { text: '4', bbox: { x0: 16, y0: 200, x1: 32, y1: 232 } },
                  ],
                },
                {
                  text: '—¥239.93',
                  bbox: { x0: 0, y0: 100, x1: 400, y1: 152 },
                  symbols: [
                    { text: '—', bbox: { x0: 0, y0: 140, x1: 40, y1: 150 } },
                    { text: '2', bbox: { x0: 40, y0: 100, x1: 66, y1: 151 } },
                    { text: '3', bbox: { x0: 66, y0: 100, x1: 92, y1: 151 } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}
const heights = extractHeights(fakeTesseract)
assert.equal(heights.get(240), 32, '一般字級')
assert.equal(heights.get(239.93), 51, '大字：用數字字元高度，不受破折號影響')

const sized = parsePaymentText(`—¥239.93\n订单 金额 ¥240.00`, heights)
assert.equal(sized.amounts[0].value, 239.93, '字級大的要排前面')
assert.equal(sized.amounts[0].height, 51)
assert.equal(sized.amounts[1].value, 240)
assert.equal(pickDefaultAmount(sized.amounts, '').value, 239.93, '預設選字級最大的')

/* 幣別不同時要並存，指定幣別優先於字級 */
const twoCurrencies = parsePaymentText(
  `MOP 192.74\nCNY 158.00`,
  new Map([
    [192.74, 51],
    [158, 32],
  ]),
)
assert.equal(twoCurrencies.amounts.length, 2, '不同幣別都要保留')
assert.equal(twoCurrencies.amounts[0].value, 192.74)
assert.equal(pickDefaultAmount(twoCurrencies.amounts, 'CNY').value, 158, '指定幣別優先於字級')

/* 小數點被讀丟時（8.92 讀成 892），留有小數點的那個 */
const dotTwins = parsePaymentText(
  `拼单价 ¥8.92\n实付 ¥892`,
  new Map([
    [892, 44],
    [8.92, 35],
  ]),
)
assert.equal(dotTwins.amounts.length, 1, '同一個數字的無小數點讀法要丟掉')
assert.equal(dotTwins.amounts[0].value, 8.92)
assert.equal(pickDefaultAmount(dotTwins.amounts, 'CNY').value, 8.92, '預設要是 8.92 而不是 892')

/* 合併兩個模式時也適用 */
const dotTwinsMerged = mergeParsed([
  { dates: [], amounts: [{ currency: 'CNY', value: 892, text: '892', labeled: false, score: 5, height: 44 }] },
  { dates: [], amounts: [{ currency: 'CNY', value: 8.92, text: '8.92', labeled: false, score: 3, height: 35 }] },
])
assert.equal(dotTwinsMerged.amounts.length, 1)
assert.equal(dotTwinsMerged.amounts[0].value, 8.92)

/* 同一個數字出現很多次時取中位數，不能被某一次的異常大字拉走 */
const digitWord = (text, height) => ({
  text,
  bbox: { x0: 0, y0: 0, x1: 10, y1: height },
  symbols: [{ text: (text.match(/\d/) ?? ['1'])[0], bbox: { x0: 0, y0: 0, x1: 10, y1: height } }],
})
const medianHeights = extractHeights({
  blocks: [
    {
      paragraphs: [
        {
          lines: [
            { words: [digitWord('5', 67), digitWord('-¥5', 35), digitWord('5', 28)] },
          ],
        },
      ],
    },
  ],
})
assert.equal(medianHeights.get(5), 35, '取中位數，不是最大值')

/* 「共5件」的 5 不是金額，它的字框不能算進來（實測會被讀成 67） */
const quantityHeights = extractHeights({
  blocks: [
    {
      paragraphs: [
        {
          lines: [{ words: [digitWord('5', 67), digitWord('件', 20), digitWord('46.39', 40)] }],
        },
      ],
    },
  ],
})
assert.equal(quantityHeights.get(5), undefined, '數量詞前面的數字不算金額的字級')
assert.equal(quantityHeights.get(46.39), 40, '同一行的金額不受影響')

/* ¥ 被讀成 y 或羊時還是要認得出來 */
const misreadYen = parsePaymentText('共 5 件 , 合 计 y 46.39\n实付 羊 12.30')
assert.equal(misreadYen.amounts[0].value, 46.39)
assert.equal(misreadYen.amounts[0].currency, 'CNY')
assert.equal(misreadYen.amounts[0].labeled, true, 'y 要當成 ¥，前面的「合计」才算標籤')
assert.equal(misreadYen.amounts[1].currency, 'CNY')
/* 英文字尾的 y 不能被當成幣別 */
assert.equal(parsePaymentText('Delivery 5').amounts.length, 0)

/* 合併兩種模式時，同一個金額取字級較大的描述 */
const mergedByHeight = mergeParsed([
  { dates: [], amounts: [{ currency: 'CNY', value: 95, labeled: false, score: 1, height: 20 }] },
  { dates: [], amounts: [{ currency: 'CNY', value: 95, labeled: true, score: 5, height: 51 }] },
])
assert.equal(mergedByHeight.amounts[0].height, 51)

/* ---------- 兩次辨識結果合併 ---------- */
const merged = mergeParsed([
  {
    dates: [{ ms: 1000, hasTime: true, text: 'a' }],
    amounts: [
      { currency: 'CNY', value: 95, labeled: false, score: 1 },
      { currency: 'MOP', value: 20, labeled: true, score: 2 },
    ],
  },
  {
    dates: [{ ms: 1000, hasTime: false, text: 'b' }],
    amounts: [
      { currency: 'CNY', value: 95, labeled: true, score: 5 },
      { currency: 'CNY', value: 7, labeled: false, score: 1 },
    ],
  },
])
assert.equal(merged.dates.length, 1, '同一時間只留一筆')
assert.equal(merged.amounts.length, 3)
assert.equal(merged.amounts[0].value, 95, '分數高的要排前面')
assert.equal(merged.amounts[0].labeled, true, '同一筆金額要取分數高的那份')
assert.deepEqual(parsePaymentText(''), { dates: [], amounts: [] })
assert.deepEqual(mergeParsed([]), { dates: [], amounts: [] })

/* 停車費：真實金額在 67.00，同一頁的流水號裡也有 67 但不該被算進去 */
const parking = `23:05 al = (6% AR EE 台山 港 航 经 营 开 发 有 限 公 司 -67.00
目前 状态 支付 成 功
支付 时 间 2026/9/13 18:01:50
商家 单 号 201211030016000532609130067961`
const pk = parsePaymentText(parking)
assert.equal(pk.amounts.length, 1, '流水號裡的 67 不該被算成金額')
assert.equal(pk.amounts[0].value, 67)
assert.equal(pk.amounts[0].text, '67.00')
assert.equal(pickDate(pk.dates), new Date(2026, 8, 13, 18, 1, 50).getTime())

/* 沒有金額也無日期時要安全回傳 */
assert.deepEqual(parsePaymentText(''), { dates: [], amounts: [] })
assert.equal(pickDate([]), 0)
assert.equal(pickDefaultAmount([], 'MOP'), null)

/* ---------- MD5 ---------- */
const md5 = (s) => md5Hex(new TextEncoder().encode(s))
assert.equal(md5(''), 'd41d8cd98f00b204e9800998ecf8427e')
assert.equal(md5('abc'), '900150983cd24fb0d6963f7d28e17f72')
assert.equal(md5('message digest'), 'f96b697d7cb7938d525a2f31aaf161d0')
assert.equal(
  md5('The quick brown fox jumps over the lazy dog'),
  '9e107d9d372bb6826bd81d3542a419d6',
)
/* 跨 64 byte 邊界 */
assert.equal(
  md5('12345678901234567890123456789012345678901234567890123456789012345678901234567890'),
  '57edf4a22be3c955ac49da2e2107b67a',
)
/* 相同內容必相同、不同內容必不同 */
assert.equal(md5('payment'), md5('payment'))
assert.notEqual(md5('payment'), md5('paymenT'))

/* ---------- 匯出／匯入：來回必須一模一樣 ---------- */
const encode = async (blob) => `B64:${blob.tag}`
const decode = async (b64) => ({ tag: String(b64).slice(4) })

const makeRecord = (over = {}) => ({
  id: 'r1',
  fileName: 'a.png',
  file: { tag: 'AAA' },
  fileTime: 1700000000000,
  fileTimeSource: 'exif',
  hash: 'h1',
  ocrStatus: 'done',
  ocrText: '付款金額 ¥ 128.50',
  ocrError: '',
  amounts: [{ currency: 'CNY', value: 128.5, labeled: true, text: '128.50' }],
  currency: 'CNY',
  currencyLocked: true,
  amount: '128.5',
  paidAtText: '2024-03-05 14:22',
  paidAtManual: false,
  payerId: 'p1',
  beneficiaryIds: ['p2'],
  note: '午餐',
  ...over,
})

const originals = [
  makeRecord(),
  makeRecord({ id: 'r2', fileName: 'b.png', file: { tag: 'BBB' }, hash: 'h2', note: '', amount: '' }),
  /* 一筆有三張圖片的記錄：主要圖片＋兩張附加圖片 */
  makeRecord({
    id: 'r3',
    fileName: 'c.png',
    file: { tag: 'CCC' },
    hash: 'h3',
    extraImages: [
      { id: 'e1', file: { tag: 'E1' }, fileName: 'c-2.png', hash: 'he1', fileTime: 5, fileTimeSource: 'file' },
      { id: 'e2', file: { tag: 'E2' }, fileName: 'c-3.png', hash: 'he2', fileTime: 6, fileTimeSource: 'file' },
    ],
  }),
]
const personList = [
  { id: 'p1', name: '我', isSelf: true },
  { id: 'p2', name: '小明', isSelf: false },
]

const backup1 = await toBackup([{ name: '日常', records: originals, persons: personList, defaultCurrency: 'MOP' }], encode)
const restored = await fromBackup(backup1, decode)
const backup2 = await toBackup(
  [{ name: '日常', records: restored.records, persons: restored.persons, defaultCurrency: restored.defaultCurrency }],
  encode,
)

assert.deepEqual(backup2.sheets[0].records, backup1.sheets[0].records, '匯入後的資料必須和匯出前一樣')
assert.deepEqual(backup2.sheets[0].persons, backup1.sheets[0].persons)
assert.equal(backup2.sheets[0].defaultCurrency, 'MOP')
assert.equal(backup2.version, 2, '新的備份格式是 v2')
assert.equal(backup2.sheets[0].name, '日常', '分頁名稱要一起帶走')

/* 附加圖片也要跟著備份來回（base64 → File → base64） */
assert.equal(backup1.sheets[0].records[2].images.length, 2, '兩張附加圖片都要寫進備份')
assert.equal(backup1.sheets[0].records[2].images[0].image, 'B64:E1')
assert.deepEqual(
  backup1.sheets[0].records[2].images.map((i) => ({ hash: i.hash, fileTime: i.fileTime })),
  [
    { hash: 'he1', fileTime: 5 },
    { hash: 'he2', fileTime: 6 },
  ],
)
assert.equal(restored.records[2].extraImages.length, 2, '匯入後附加圖片還在')
assert.deepEqual(
  restored.records[2].extraImages.map((i) => i.file.tag),
  ['E1', 'E2'],
)

/* 合併：空的全部進，再一次就全部略過 */
const first = mergeRecords([], restored.records)
assert.equal(first.added.length, 3)
assert.equal(first.skipped, 0)
const second = mergeRecords(first.added, restored.records)
assert.equal(second.added.length, 0)
assert.equal(second.skipped, 3)

/* ---------- 鎖定與「多金額選項不再出現」也要跟著備份走 ---------- */
const lockedBackup = await toBackup(
  [
    {
      name: '',
      defaultCurrency: '',
      persons: personList,
      records: [
        makeRecord({ id: 'r9', locked: true, amountChooserOff: true }),
        makeRecord({ id: 'r10', hash: 'h10' }),
      ],
    },
  ],
  encode,
)
assert.equal(lockedBackup.sheets[0].records[0].locked, true, '鎖定要寫進備份')
assert.equal(lockedBackup.sheets[0].records[0].amountChooserOff, true, '不再顯示多金額選項也要寫進備份')
assert.equal(lockedBackup.sheets[0].records[1].locked, false)
const lockedRestored = await fromBackup(lockedBackup, decode)
assert.equal(lockedRestored.records[0].locked, true, '匯入後仍然是鎖定')
assert.equal(lockedRestored.records[0].amountChooserOff, true)
assert.equal(lockedRestored.records[1].amountChooserOff, false)
/* 舊備份沒有這兩個欄位時，一律當成沒鎖定 */
const legacy = await fromBackup(
  { app: 'payment-records', version: 1, records: [{ id: 'old', fileName: 'x.png' }] },
  decode,
)
assert.equal(legacy.records[0].locked, false)
assert.equal(legacy.records[0].amountChooserOff, false)
/* 舊備份沒有 images 欄位 → 空的附加圖片，不會壞掉 */
assert.deepEqual(legacy.records[0].extraImages, [])
/* 舊備份沒有 marks 欄位 → 空陣列，不會壞掉 */
assert.deepEqual(legacy.records[0].marks, [])
/* 舊備份沒有 splits 欄位 → 空陣列，不會壞掉 */
assert.deepEqual(legacy.records[0].splits, [])

/* ---------- 受益人金額分配（splits）也要跟著備份來回 ---------- */
const splitsBackup = await toBackup(
  [
    {
      name: '分配',
      defaultCurrency: '',
      persons: personList,
      records: [
        {
          ...makeRecord({ id: 'r-split', hash: 'h-split', amount: '300' }),
          splits: [
            { id: 's1', beneficiaryIds: ['p1'], amountText: '90', amount: 90, content: '自己的' },
            { id: 's2', beneficiaryIds: ['p2'], amountText: '70', amount: 70, content: '午餐' },
          ],
          splitDraft: [{ id: 'd1', beneficiaryIds: ['p2'], amountText: '20+', content: '未完成草稿' }],
        },
      ],
    },
  ],
  encode,
)
assert.equal(splitsBackup.sheets[0].records[0].splits.length, 2, '分配要寫進備份')
assert.equal(splitsBackup.sheets[0].records[0].splits[1].content, '午餐')
assert.equal(splitsBackup.sheets[0].records[0].splitDraft[0].amountText, '20+', '未完成草稿要寫進備份')
const splitsRestored = await fromBackup(splitsBackup, decode)
assert.deepEqual(
  splitsRestored.records[0].splits.map((s) => [s.id, s.beneficiaryIds.join(','), s.amount, s.content]),
  [
    ['s1', 'p1', 90, '自己的'],
    ['s2', 'p2', 70, '午餐'],
  ],
  '匯入後分配還在',
)
assert.deepEqual(
  splitsRestored.records[0].splitDraft.map((d) => [d.id, d.beneficiaryIds.join(','), d.amountText, d.content]),
  [['d1', 'p2', '20+', '未完成草稿']],
  '匯入後未完成草稿還在',
)
assert.deepEqual(legacy.records[0].splitDraft, [], '舊備份沒有 splitDraft → 空陣列')

/* ---------- 看圖標記（人物／文字）也要跟著備份來回 ---------- */
const marksBackup = await toBackup(
  [
    {
      name: '標記',
      defaultCurrency: '',
      persons: personList,
      records: [
        {
          ...makeRecord({ id: 'r-mark', hash: 'h-mark' }),
          marks: [
            createPersonMark(personList[1], 0.2, 0.3, 'mk1'),
            setMarkOpacity(createTextMark('買單', 0.6, 0.7, 'mk2'), 45),
          ],
          extraImages: [
            {
              id: 'e1',
              file: { tag: 'E1' },
              fileName: 'm-2.png',
              hash: 'h-e1',
              fileTime: 1,
              fileTimeSource: 'file',
              marks: [createTextMark('附加圖上的字', 0.4, 0.5, 'mk3')],
            },
          ],
        },
      ],
    },
  ],
  encode,
)
assert.equal(marksBackup.sheets[0].records[0].marks.length, 2, '主要圖片的標記要寫進備份')
assert.equal(marksBackup.sheets[0].records[0].images[0].marks[0].id, 'mk3', '附加圖片的標記也要寫進備份')
const marksRestored = await fromBackup(marksBackup, decode)
assert.deepEqual(
  marksRestored.records[0].marks.map((m) => m.id),
  ['mk1', 'mk2'],
  '匯入後主要圖片的標記還在',
)
assert.equal(marksRestored.records[0].marks[0].personName, '小明')
assert.equal(marksRestored.records[0].marks[0].x, 0.2)
assert.equal(marksRestored.records[0].marks[1].opacity, 45, '透明化（1～100）要跟著備份走')
assert.equal(marksRestored.records[0].extraImages[0].marks[0].text, '附加圖上的字', '匯入後附加圖片的標記還在')

/* ---------- 分頁 ---------- */
assert.equal(cleanSheetName('  日常  '), '日常')
assert.equal(cleanSheetName(''), '預設')
assert.equal(cleanSheetName('x'.repeat(60)).length, 40, '名稱太長要截短')
assert.equal(uniqueSheetName([{ name: '日常' }], '日常'), '日常（2）')
assert.equal(uniqueSheetName([{ name: '日常' }, { name: '日常（2）' }], '日常'), '日常（3）')
assert.equal(uniqueSheetName([], '工作'), '工作')

/* 只有一個分頁時主畫面維持「付款記錄」，多個才加上分頁名稱 */
const twoSheets = [
  { id: 's1', name: '日常' },
  { id: 's2', name: '工作' },
]
assert.equal(sheetCardTitle([], ''), '付款記錄')
assert.equal(sheetCardTitle([{ id: 's1', name: '日常' }], 's1'), '付款記錄')
assert.equal(sheetCardTitle(twoSheets, 's2'), '工作_付款記錄')
assert.equal(sheetCardTitle(twoSheets, 'nope'), '付款記錄', '找不到就退回原本的標題')

assert.deepEqual(sortSheets([{ seq: 2 }, { seq: 0 }, { seq: 1 }]).map((s) => s.seq), [0, 1, 2])
assert.equal(nextSheetSeq([{ seq: 1 }, { seq: 4 }]), 5)
assert.equal(nextSheetSeq([]), 1)
assert.equal(sheetOf({ sheetId: 'a' }, 'fallback'), 'a')
assert.equal(sheetOf({}, 'fallback'), 'fallback', '舊資料沒有 sheetId 時算在 fallback 分頁')

const fresh = makeSheet('日常', 3)
assert.equal(fresh.name, '日常')
assert.equal(fresh.seq, 3)
assert.ok(fresh.id && fresh.createdAt, '新分頁要有 id 與建立時間')

/* 多個分頁的備份：攤平給匯入用，重複的 id 會重新編號 */
const multi = await toBackup(
  [
    { name: '甲', persons: [{ id: 'p1', name: 'Vincent' }], records: [{ id: 'r1', fileName: 'a.png' }] },
    { name: '乙', persons: [{ id: 'p1', name: 'Ben' }], records: [{ id: 'r1', fileName: 'b.png' }] },
  ],
  encode,
)
assert.equal(multi.sheets.length, 2)
assert.deepEqual(sheetsFromBackup(multi).map((s) => s.name), ['甲', '乙'])
const flattened = await fromBackup(multi, decode)
assert.equal(flattened.records.length, 2, '多個分頁的記錄都要攤平帶進來')
assert.equal(new Set(flattened.records.map((r) => r.id)).size, 2, '撞到的 id 要重新編號')
assert.equal(new Set(flattened.persons.map((p) => p.id)).size, 2)
assert.deepEqual(flattened.sheetNames, ['甲', '乙'])
/* 一個分頁的內容直接寫成一段備份 */
const single = await toBackupSheet({ name: '甲', persons: [], records: [], defaultCurrency: 'CNY' }, encode)
assert.equal(single.name, '甲')
assert.equal(single.defaultCurrency, 'CNY')
assert.deepEqual(single.records, [])

/* ---------- 人物對齊（別名） ---------- */
const existingPeople = [
  { id: 'a1', name: 'Vincent', isSelf: true, aliases: [] },
  { id: 'a2', name: 'Ben', isSelf: false, aliases: [] },
]

/* 只差大小寫或頭尾空白 → 自動同一人，比對本來就忽略大小寫，不必存別名 */
const caseOnly = resolvePersons(existingPeople, [
  { id: 'x1', name: 'VINCENT', isSelf: false, aliases: [] },
  { id: 'x2', name: '  Ben ', isSelf: false, aliases: [] },
])
assert.equal(caseOnly.needsDecision.length, 0)
assert.equal(caseOnly.idMap.get('x1'), 'a1')
assert.equal(caseOnly.idMap.get('x2'), 'a2')
assert.equal(caseOnly.persons.length, 2)
assert.deepEqual(caseOnly.persons.find((p) => p.id === 'a1').aliases, [])
assert.deepEqual(caseOnly.persons.find((p) => p.id === 'a2').aliases, [])

/* 完全不同的寫法（餅 vs Ben）對不上，要問使用者 */
const needAsk = resolvePersons(existingPeople, [
  { id: 'y1', name: '餅', isSelf: false, aliases: [] },
])
assert.equal(needAsk.needsDecision.length, 1)
assert.equal(needAsk.needsDecision[0].name, '餅')
assert.equal(needAsk.idMap.size, 0)

/* 選「對應到 Ben」→ 記成別名 */
const aligned = resolvePersons(
  existingPeople,
  [{ id: 'y1', name: '餅', isSelf: false, aliases: [] }],
  { y1: 'a2' },
)
assert.equal(aligned.needsDecision.length, 0)
assert.equal(aligned.idMap.get('y1'), 'a2')
assert.equal(aligned.persons.length, 2)
assert.deepEqual(aligned.persons.find((p) => p.id === 'a2').aliases, ['餅'])

/* 別名記住之後，下次同一個寫法不用再問 */
const again = resolvePersons(aligned.persons, [
  { id: 'y1', name: '餅', isSelf: false, aliases: [] },
])
assert.equal(again.needsDecision.length, 0)
assert.equal(again.idMap.get('y1'), 'a2')

/* 選「建立新人物」→ 增加新人物 */
const asNew = resolvePersons(
  existingPeople,
  [{ id: 'y1', name: '餅', isSelf: false, aliases: [] }],
  { y1: 'new' },
)
assert.equal(asNew.persons.length, 3)
assert.equal(asNew.idMap.get('y1'), 'y1')
assert.equal(asNew.persons.find((p) => p.id === 'y1').name, '餅')

/* 匯入檔裡的「自己」不會蓋掉現有的自己 */
const selfKeep = resolvePersons(
  existingPeople,
  [{ id: 'z1', name: '小明', isSelf: true, aliases: [] }],
  { z1: 'new' },
)
assert.equal(selfKeep.persons.filter((p) => p.isSelf).length, 1)
assert.equal(selfKeep.persons.find((p) => p.id === 'a1').isSelf, true)
assert.equal(selfKeep.persons.find((p) => p.id === 'z1').isSelf, false)

/* 目前完全沒有其他人物時（第一次匯入）不應該問任何問題 */
const firstImport = resolvePersons([], restored.persons)
assert.equal(firstImport.needsDecision.length, 0)
assert.equal(firstImport.persons.length, 2)

/* 記錄的付錢人／受益人會換成對齊後的 id，重複的會去掉 */
const mapped = remapRecords(
  [
    { id: 'r1', payerId: 'y1', beneficiaryIds: ['y1', 'y2'] },
    { id: 'r2', payerId: 'unknown', beneficiaryIds: [] },
  ],
  new Map([
    ['y1', 'a2'],
    ['y2', 'a2'],
  ]),
)
assert.equal(mapped[0].payerId, 'a2')
assert.deepEqual(mapped[0].beneficiaryIds, ['a2'])
assert.equal(mapped[1].payerId, 'unknown')

/* 壞掉的檔案要擋下來 */
await assert.rejects(() => fromBackup({ app: 'other' }, decode), /不是本程式/)
await assert.rejects(() => fromBackup(null, decode), /不是本程式/)

/* ---------- 分享連結參數 ---------- */
assert.deepEqual(parseShareParams('?persons=Vincent,Ben,Ken&currency=CNY'), {
  names: ['Vincent', 'Ben', 'Ken'],
  currency: 'CNY',
  notes: [],
})
/* 備注分類也可以從連結帶進來（空白、括號都要保留） */
assert.deepEqual(parseShareParams('?notes=吃_早餐,租車_高速費(去程),飲_廢水( )').notes, [
  '吃_早餐',
  '租車_高速費(去程)',
  '飲_廢水( )',
])
assert.deepEqual(parseShareParams('?notes=吃_早餐,吃_早餐').notes, ['吃_早餐'], '重複只留一個')
assert.deepEqual(parseShareParams('?notes=a、b；c').notes, ['a', 'b', 'c'], '中文分隔號也要能用')
/* 中文逗號、頓號、分號都要能分隔；空白要去掉 */
assert.deepEqual(parseShareParams('?persons=%E9%99%B3%E5%A4%A7%E6%96%87%E3%80%81Ben%3BKen').names, [
  '陳大文',
  'Ben',
  'Ken',
])
/* 重複的名字只留一個（忽略大小寫） */
assert.deepEqual(parseShareParams('?persons=Vincent,vincent,VINCENT').names, ['Vincent'])
/* 幣別只收 3 個英文字母 */
assert.equal(parseShareParams('?currency=cny').currency, 'CNY')
assert.equal(parseShareParams('?currency=人民幣').currency, '')
assert.equal(parseShareParams('?currency=ABCD').currency, '')
/* 沒有參數、空字串都不該出錯 */
assert.deepEqual(parseShareParams(''), { names: [], currency: '', notes: [] })
assert.deepEqual(parseShareParams('?foo=bar'), { names: [], currency: '', notes: [] })
assert.deepEqual(parseShareParams('?persons=,,, ,').names, [])
/* 數量與長度要設上限，避免有人用超長網址灌爆資料 */
assert.equal(parseShareParams(`?persons=${Array.from({ length: 50 }, (_, i) => `n${i}`).join(',')}`).names.length, 30)
assert.equal(parseShareParams(`?persons=${'x'.repeat(200)}`).names[0].length, 40)
/* 控制字元要清掉 */
assert.deepEqual(parseShareParams('?persons=%00A%1FB').names, ['AB'])

/* ---------- HEIC 偵測（看檔頭，不看副檔名） ---------- */
const ftyp = (brand, len = 24) => {
  const b = new Uint8Array(len)
  b.set([...'ftyp'].map((c) => c.charCodeAt(0)), 4)
  b.set([...brand].map((c) => c.charCodeAt(0)), 8)
  return new Blob([b])
}

assert.equal(await isHeic(ftyp('heic')), true, 'iPhone 相機的 HEIC')
assert.equal(await isHeic(ftyp('heix')), true)
assert.equal(await isHeic(ftyp('hevc')), true)
assert.equal(await isHeic(ftyp('mif1')), false, 'mif1 太籠統，交給後面解碼檢查處理')
assert.equal(await isHeic(ftyp('avif')), false, 'AVIF 到處都解得到，不該被當成 HEIC')
assert.equal(await isHeic(ftyp('mp42')), false, 'MP4 影片')

/* 真的 JPEG / PNG 不能被誤判 */
const jpegHead = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])
assert.equal(await isHeic(new Blob([jpegHead])), false)
const pngHead = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
assert.equal(await isHeic(new Blob([pngHead])), false)

/* 太短或有 ftyp 但位置不對，都不算 */
assert.equal(await isHeic(new Blob([new Uint8Array(4)])), false)
const shifted = new Uint8Array(16)
shifted.set([...'ftyp'].map((c) => c.charCodeAt(0)), 8)
assert.equal(await isHeic(new Blob([shifted])), false, 'ftyp 位置不對')

/* ---------- 來源-序號 ---------- */
const labelled = labelBySource([
  { id: 'a', source: '本機' },
  { id: 'b', source: '本機' },
  { id: 'c', source: '一月帳單' },
  { id: 'd', source: '本機' },
  { id: 'e' },
])
assert.equal(labelled.get('a'), '本機-1')
assert.equal(labelled.get('b'), '本機-2')
assert.equal(labelled.get('c'), '一月帳單-1', '不同來源各自從 1 開始')
assert.equal(labelled.get('d'), '本機-3', '同來源要接續編號')
assert.equal(labelled.get('e'), '本機-4', '沒有來源的視為預設來源')
assert.equal(labelBySource([]).size, 0)

/* ---------- 匯出檔名的名字片段 ---------- */
assert.equal(safeFileNamePart('Vincent'), 'Vincent')
assert.equal(safeFileNamePart('陳大文'), '陳大文')
assert.equal(safeFileNamePart('Ben/Ken'), 'BenKen', '斜線不能留在檔名裡')
assert.equal(safeFileNamePart('A:B*C?D"E<F>G|H\\I'), 'ABCDEFGHI')
assert.equal(safeFileNamePart('  spaced  '), 'spaced')
assert.equal(safeFileNamePart(''), '')
assert.equal(safeFileNamePart(undefined), '')
assert.equal(safeFileNamePart(`a${String.fromCharCode(0)}b${String.fromCharCode(31)}c`), 'abc')
assert.equal(safeFileNamePart('x'.repeat(100)).length, 40)

/* ---------- 匯出壓縮：縮放比例 ---------- */
/* 1290×2796 的手機截圖：短邊要留在 700，比例不能走掉 */
assert.equal(fitScale(1290, 2796, 700), 700 / 1290)
assert.equal(Math.round(1290 * fitScale(1290, 2796, 700)), 700)
assert.equal(Math.round(2796 * fitScale(1290, 2796, 700)), 1517)
/* 比例（長寬比）必須跟原圖一樣 */
const ratio = (w, h, s) => (w * s) / (h * s)
assert.equal(ratio(1290, 2796, fitScale(1290, 2796, 700)), 1290 / 2796)
/* 橫向圖片也看短邊 */
assert.equal(Math.round(1000 * fitScale(4000, 1000, 700)), 700)
/* 比門檻小的圖不放大 */
assert.equal(fitScale(600, 900, 700), 1)
assert.equal(fitScale(1290, 2796, 0), 1)
assert.equal(fitScale(0, 0, 700), 1)

/* ---------- 存進 IndexedDB 的圖片格式（Safari 不能直接存 Blob） ---------- */
const srcFile = new File([new Uint8Array([1, 2, 3, 4, 5])], 'IMG_1.PNG', {
  type: 'image/png',
  lastModified: 1234,
})
const storedRow = { fileName: 'IMG_1.PNG', fileTime: 999, ...(await fileToStored(srcFile)) }
assert.equal(storedRow.file, undefined, '存下來的資料不能有 file 這個欄位')
assert.equal(storedRow.fileType, 'image/png')
assert.ok(storedRow.fileBytes instanceof ArrayBuffer, '要存 bytes')

const revived = storedToFile(storedRow)
assert.equal(revived.name, 'IMG_1.PNG')
assert.equal(revived.type, 'image/png')
assert.equal(revived.lastModified, 1234)
assert.equal(revived.size, 5)
assert.deepEqual([...new Uint8Array(await revived.arrayBuffer())], [1, 2, 3, 4, 5], '讀回來的內容要一樣')

/* 舊格式（直接把 File 存進去）也要讀得回來 */
assert.equal(storedToFile({ file: srcFile }), srcFile)
/* 沒有 lastModified 就退回 fileTime */
assert.equal(storedToFile({ fileName: 'a', fileBytes: new ArrayBuffer(1), fileTime: 777 }).lastModified, 777)
/* 手動新增的記錄沒有圖片 */
assert.equal(storedToFile({}), null)
assert.equal(storedToFile(null), null)
assert.equal(storedToFile(undefined), null)

/* ---------- 分享連結名單的指紋（用來記住已經套用過） ---------- */
assert.equal(shareLinkKey(['Vincent', 'Ben']), shareLinkKey(['ben', 'VINCENT']), '大小寫與順序不影響')
assert.equal(shareLinkKey(['Vincent']), 'vincent')
assert.notEqual(shareLinkKey(['Vincent']), shareLinkKey(['Vincent', 'Ben']), '不同名單要不同指紋')
assert.equal(shareLinkKey(['Vincent', 'Vincent']), 'vincent', '重複的名字只算一次')
assert.equal(shareLinkKey([]), '')
assert.equal(shareLinkKey(undefined), '')

/* ---------- 圖片型別判斷（iOS 貼上會給 UTI：public.jpeg） ---------- */
const sniffJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const sniffPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const chars = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)))

/* 真實情境：宣告值是 UTI（public.jpeg），檔頭是 JPEG */
assert.equal(sniffImageType(sniffJpeg, 'public.jpeg'), 'image/jpeg')
assert.equal(sniffImageType(sniffPng, 'public.png'), 'image/png')
/* 檔頭優先於錯誤的宣告值 */
assert.equal(sniffImageType(sniffJpeg, 'text/plain'), 'image/jpeg')
/* 認不出檔頭時，把 UTI 轉成 MIME */
assert.equal(sniffImageType(new Uint8Array(4), 'public.jpeg'), 'image/jpeg')
assert.equal(sniffImageType(new Uint8Array(4), 'public.heic'), 'image/heic')
/* 空型別＋認不出檔頭 → 空字串，呼叫端才知道「不是圖」 */
assert.equal(sniffImageType(new Uint8Array(4), ''), '')
assert.equal(sniffImageType(new Uint8Array(4), 'application/pdf'), 'application/pdf')
/* 其他檔頭 */
assert.equal(sniffImageType(chars('GIF89a')), 'image/gif')
assert.equal(sniffImageType(chars('RIFF0000WEBPVP8 ')), 'image/webp')
assert.equal(sniffImageType(chars('0000ftypheic0000')), 'image/heic')
assert.equal(sniffImageType(new Uint8Array([0x42, 0x4d, 0x00])), 'image/bmp')

/* ---------- MIME → 副檔名 ---------- */
assert.equal(extFromMime('image/jpeg'), 'jpg')
assert.equal(extFromMime('image/png'), 'png')
assert.equal(extFromMime('image/heic'), 'heic')
assert.equal(extFromMime('something-else'), 'png')

/* ---------- 人物與記錄的關聯 ---------- */
const recA = { id: 'r1', payerId: 'p1', beneficiaryIds: ['p2', 'p3'] }
const recB = { id: 'r2', payerId: 'p2', beneficiaryIds: [] }
assert.equal(recordsUsingPerson([recA, recB], 'p1').length, 1, '付款人也算用到')
assert.equal(recordsUsingPerson([recA, recB], 'p3').length, 1, '受益人也算用到')
assert.equal(recordsUsingPerson([recA, recB], 'p2').length, 2, '兩種身分都算')
assert.equal(recordsUsingPerson([recA, recB], 'p9').length, 0, '沒用到就沒有')
assert.equal(recordsUsingPerson([recA, recB], '').length, 0, '空 id 不算')

const people = [
  { id: 'p1', name: 'Vincent' },
  { id: 'p2', name: 'Ben' },
]
assert.deepEqual(
  personNameSnapshot(recA, people),
  { p1: 'Vincent', p2: 'Ben' },
  '快照只存認得出來的名字（p3 不在清單裡就不存）',
)

/* 人物不見了：有名字快照就補回來，沒名字的不亂補 */
const dangling = [
  { id: 'r1', payerId: 'pX', beneficiaryIds: ['p1'], personNames: { pX: '阿明' } },
  { id: 'r2', payerId: 'pY', beneficiaryIds: [], personNames: {} },
]
const healed = restoreMissingPersons(people, dangling)
assert.equal(healed.restored.length, 1, '只有有名字的補回來')
assert.equal(healed.restored[0].name, '阿明')
assert.equal(healed.persons.length, 3)
assert.equal(healed.persons.filter((p) => p.id === 'p3').length, 0, '不重複補')
assert.deepEqual(
  restoreMissingPersons(healed.persons, dangling).restored.length,
  0,
  '補過就不再補一次',
)
assert.deepEqual(missingPersonIds(people, dangling[0]), ['pX'], '還缺的 id 要能查出來')
assert.deepEqual(missingPersonIds(healed.persons, dangling[0]), [], '補回來之後就不缺了')

/* ---------- 從貼上的文字取出分享參數 ---------- */
assert.equal(
  searchFromText('https://vincentwongmax.github.io/payments/?persons=A,B&currency=CNY'),
  '?persons=A,B&currency=CNY',
  '整串網址',
)
assert.equal(searchFromText('?persons=A'), '?persons=A', '只有查詢字串')
assert.equal(searchFromText('persons=A&currency=CNY'), '?persons=A&currency=CNY', '只有參數')
assert.equal(searchFromText('  Vincent,Ben  '), '', '看不出參數就當作沒有')
assert.equal(searchFromText(''), '')
assert.deepEqual(parseShareParams(searchFromText('x.com/?persons=Vincent,Ben&currency=CNY')), {
  names: ['Vincent', 'Ben'],
  currency: 'CNY',
  notes: [],
})

/* ---------- 備注分類 ---------- */
assert.ok(DEFAULT_NOTE_CATEGORIES.includes('吃_早餐'))
assert.ok(DEFAULT_NOTE_CATEGORIES.includes('飲_廢水( )'), '空白括號要原樣保留')
assert.equal(DEFAULT_NOTE_CATEGORIES.length, 10)
assert.deepEqual(
  seedNoteCategories().slice(0, 3).map((c) => c.text),
  ['吃_早餐', '吃_午餐', '吃_晚餐'],
)
assert.ok(seedNoteCategories().every((c) => c.link === false), '預設的不是從連結來的')

/* 去重（忽略大小寫與前後空白）、空的丟掉、連結標記要保留 */
const mergedNotes = normalizeNoteCategories([
  '吃_早餐',
  { text: ' 吃_早餐 ', link: true },
  { text: '打車(去程)', link: true },
  { text: '   ' },
  'AB',
  'ab',
])
assert.deepEqual(
  mergedNotes.map((c) => c.text),
  ['吃_早餐', '打車(去程)', 'AB'],
)
assert.equal(mergedNotes[0].link, true, '同一個分類只要有一個來自連結就標成連結')

/* 重置時：沒勾就只留連結來的；有勾就全留 */
const list = normalizeNoteCategories([
  { text: '內建', link: false },
  { text: '連結來的', link: true },
])
assert.deepEqual(
  keepNoteCategories(list, false).map((c) => c.text),
  ['連結來的'],
)
assert.deepEqual(
  keepNoteCategories(list, true).map((c) => c.text),
  ['內建', '連結來的'],
)
assert.equal(noteKey('  吃_早餐  '), '吃_早餐')

/* 分類管理：上下移、刪除、改名 */
const catBase = normalizeNoteCategories(['A', 'B', 'C'])
assert.deepEqual(moveNoteCategory(catBase, 0, 1).map((c) => c.text), ['B', 'A', 'C'])
assert.deepEqual(moveNoteCategory(catBase, 2, -1).map((c) => c.text), ['A', 'C', 'B'])
assert.deepEqual(moveNoteCategory(catBase, 0, -1).map((c) => c.text), ['A', 'B', 'C'], '第一筆不能再往上')
assert.deepEqual(moveNoteCategory(catBase, 2, 1).map((c) => c.text), ['A', 'B', 'C'], '最後一筆不能再往下')
assert.deepEqual(removeNoteCategory(catBase, 'b').map((c) => c.text), ['A', 'C'], '刪除忽略大小寫')
assert.deepEqual(renameNoteCategory(catBase, 'B', 'B2').map((c) => c.text), ['A', 'B2', 'C'])
assert.equal(renameNoteCategory(catBase, 'B', 'A'), null, '跟別的分類撞名要擋下來')
assert.equal(renameNoteCategory(catBase, 'B', '   '), null, '空白要擋下來')
assert.deepEqual(
  renameNoteCategory(catBase, 'B', ' B ').map((c) => c.text),
  ['A', 'B', 'C'],
  '只差空白等於沒改',
)
const linkedCats = normalizeNoteCategories([{ text: 'X', link: true }, 'Y'])
const renamedCats = renameNoteCategory(linkedCats, 'X', 'Z')
assert.deepEqual(renamedCats.map((c) => c.text), ['Z', 'Y'], '改名保留位置')
assert.equal(renamedCats[0].link, true, '改名保留「從連結來」的標記')

/* ---------- 只匯出文字 ---------- */
const textPeople = [
  { id: 'p1', name: 'ben' },
  { id: 'p2', name: 'Patrick' },
  { id: 'p3', name: 'Vincent' },
]
const textRecords = [
  {
    payerId: 'p1',
    beneficiaryIds: ['p3', 'p2', 'p1'],
    amount: '10',
    note: '停車費(15:14)(激流)',
    paidAtText: '2026-08-02 15:23:28',
  },
  { payerId: 'p1', beneficiaryIds: [], amount: '43', note: '', paidAtText: '' },
]
const text = recordsToText(textRecords, textPeople)
const textLines = text.split('\n')
assert.equal(textLines[0], '付錢人\t受益人\t錢\t備注\t付款時間', '第一行是欄位名稱')
assert.equal(
  textLines[1],
  'ben\tben,Patrick,Vincent\t10\t停車費(15:14)(激流)\t2026-08-02 15:23:28',
  '照範例格式輸出（受益人依名字排序、逗號分隔）',
)
assert.equal(textLines[2], 'ben\t\t43\t\t', '空的受益人／備注／時間就留空')
assert.equal(textLines.length, 3)
/* 欄位裡有 Tab 或換行要清掉，不然欄位會跑掉 */
assert.equal(
  recordsToText([{ payerId: 'p1', amount: '1\n2', note: 'a\tb' }], textPeople).split('\n')[1],
  'ben\t\t1 2\ta b\t',
)
assert.equal(recordsToText([], textPeople), '付錢人\t受益人\t錢\t備注\t付款時間', '沒有記錄只有表頭')
/* 找不到名字（人物被刪掉）也不能炸 */
assert.equal(recordsToText([{ payerId: 'gone', beneficiaryIds: ['gone'] }], textPeople).split('\n')[1], '\t\t\t\t')

/* ---------- 匯出文字：有金額分配的記錄合併成每位受益人一列（含份額、內容、代碼） ---------- */
const splitPeople = [
  { id: 'vin', name: 'Vincent' },
  { id: 'ben', name: 'Ben' },
  { id: 'ken', name: 'Ken' },
  { id: 'alice', name: 'Alice' },
]
const fixedCode = () => 'ABC'
/* 例：總金額 300，Vincent 付錢，Vincent 用了 90、Ben 用了 70、Ken 用了 140
   → 3 筆裡 Vincent 自己那一筆省略，只匯出 2 筆（Ben 70、Ken 140） */
const splitRecord = {
  payerId: 'vin',
  beneficiaryIds: ['vin', 'ben', 'ken'],
  amount: '300',
  note: '晚餐',
  paidAtText: '2026-09-06 13:47',
  splits: [
    { id: 's1', beneficiaryIds: ['vin'], amountText: '90', amount: 90, content: 'Vincent 的' },
    { id: 's2', beneficiaryIds: ['ben'], amountText: '70', amount: 70, content: 'Ben 的午餐' },
    { id: 's3', beneficiaryIds: ['ken'], amountText: '140', amount: 140, content: '' },
  ],
}
const splitText = recordsToText([splitRecord], splitPeople, fixedCode)
const splitLines = splitText.split('\n')
assert.equal(splitLines.length, 3, '表頭＋2 筆（付錢人自己那一筆省略）')
assert.equal(
  splitLines[1],
  'Vincent\tBen\t70\t晚餐{70} {Ben 的午餐}{ABC1/2}\t2026-09-06 13:47',
  '第一筆：付錢人、受益人、合併金額、備注（原備注{份額} {內容}{代碼 1/2}）、付款時間',
)
assert.equal(splitLines[2], 'Vincent\tKen\t140\t晚餐{140}{ABC2/2}\t2026-09-06 13:47', '沒有內容時省略 {內容}；代碼相同')
assert.ok(!splitText.includes('Vincent\tVincent'), '付錢人＝受益人的那一筆不匯出')

/* 付錢人不是受益人 → 三位受益人都要匯出（3 筆，代碼 1/3、2/3、3/3） */
const otherPayer = recordsToText(
  [{ ...splitRecord, payerId: 'alice', splits: splitRecord.splits.map((s) => ({ ...s })) }],
  splitPeople,
  fixedCode,
)
assert.equal(otherPayer.split('\n').length, 4, '付錢人不是受益人：3 筆都匯出')
assert.equal(otherPayer.split('\n')[1], 'Alice\tVincent\t90\t晚餐{90} {Vincent 的}{ABC1/3}\t2026-09-06 13:47')
assert.equal(otherPayer.split('\n')[2], 'Alice\tBen\t70\t晚餐{70} {Ben 的午餐}{ABC2/3}\t2026-09-06 13:47')
assert.equal(otherPayer.split('\n')[3], 'Alice\tKen\t140\t晚餐{140}{ABC3/3}\t2026-09-06 13:47')

/* 一列選了多位受益人（平分）→ 每位各一筆，付錢人自己那一筆省略 */
const sharedRow = recordsToText(
  [
    {
      payerId: 'vin',
      beneficiaryIds: ['vin', 'ben', 'ken'],
      amount: '300',
      note: '晚餐',
      paidAtText: '2026-09-06 13:47',
      splits: [{ id: 's1', beneficiaryIds: ['vin', 'ben', 'ken'], amountText: '300', amount: 300, content: '一起' }],
    },
  ],
  splitPeople,
  fixedCode,
)
assert.deepEqual(
  sharedRow.split('\n').slice(1),
  [
    'Vincent\tBen\t100\t晚餐{100} {一起}{ABC1/2}\t2026-09-06 13:47',
    'Vincent\tKen\t100\t晚餐{100} {一起}{ABC2/2}\t2026-09-06 13:47',
  ],
  '300 平分 3 人，Vincent 自己省略，Ben／Ken 各 100',
)

/* 同一受益人在多筆分配列 → 合併成一列（一張單一位受益人只有一筆） */
const mergedRecord = {
  payerId: 'vin',
  beneficiaryIds: ['vin', 'ben', 'ken'],
  amount: '100',
  note: '廢水',
  paidAtText: '2026-09-06 13:47',
  splits: [
    { id: 'm1', beneficiaryIds: ['vin'], amountText: '50', amount: 50, content: 'A物品' },
    { id: 'm2', beneficiaryIds: ['ben'], amountText: '20', amount: 20, content: 'B物品' },
    { id: 'm3', beneficiaryIds: ['ken'], amountText: '10', amount: 10, content: 'C物品' },
    { id: 'm4', beneficiaryIds: ['vin', 'ben', 'ken'], amountText: '20', amount: 20, content: 'D物品' },
  ],
}
const mergedText = recordsToText([mergedRecord], splitPeople, () => 'XYZ')
const mergedLines = mergedText.split('\n')
assert.equal(mergedLines.length, 3, '表頭＋2 筆（Vincent 是付款人省略；Ben、Ken 各合併成一筆）')
assert.equal(
  mergedLines[1],
  'Vincent\tBen\t26.67\t廢水{20+6.67} {B物品+D物品}{XYZ1/2}\t2026-09-06 13:47',
  'Ben：20 + 20/3(6.67) = 26.67，內容 B物品+D物品，代碼 1/2',
)
assert.equal(
  mergedLines[2],
  'Vincent\tKen\t16.67\t廢水{10+6.67} {C物品+D物品}{XYZ2/2}\t2026-09-06 13:47',
  'Ken：10 + 20/3(6.67) = 16.67，內容 C物品+D物品，代碼 2/2',
)
assert.ok(!mergedText.includes('\tVincent\t'), '付款人 Vincent 不會出現在受益人欄')

/* 預設的隨機碼：3 位大寫字母、同一筆記錄的每一列都一樣、不同筆不同碼 */
const randomExport = recordsToText([mergedRecord, { ...mergedRecord, splits: mergedRecord.splits.map((s) => ({ ...s })) }], splitPeople)
const randomLines = randomExport.split('\n').slice(1)
assert.equal(randomLines.length, 4)
const codeOf = (line) => /\{([A-Z]{3})\d+\/\d+\}/.exec(line)?.[1] ?? ''
assert.match(codeOf(randomLines[0]), /^[A-Z]{3}$/)
assert.equal(codeOf(randomLines[0]), codeOf(randomLines[1]), '同一筆記錄的列共用同一組代碼')
assert.match(randomLines[0], new RegExp(`\\{${codeOf(randomLines[0])}1/2\\}`))
assert.match(randomLines[1], new RegExp(`\\{${codeOf(randomLines[0])}2/2\\}`))
assert.notEqual(codeOf(randomLines[0]), codeOf(randomLines[2]), '不同筆記錄用不同代碼')

/* 沒有分配的記錄維持原本一列 */
assert.equal(
  recordsToText([{ ...splitRecord, splits: [] }], splitPeople).split('\n').length,
  2,
  '沒有 splits 的記錄照舊只匯出一列',
)
assert.equal(
  recordsToText([{ ...splitRecord, splits: [] }], splitPeople).split('\n')[1],
  'Vincent\tBen,Ken,Vincent\t300\t晚餐\t2026-09-06 13:47',
)

/* 普通文字模式：有分配時受益人顯示「名字(金額)」、錢欄顯示分配總額 */
const plainNoSplit = recordCells([{ ...splitRecord, splits: [] }], splitPeople)[0]
assert.deepEqual(plainNoSplit.slice(0, 3), ['Vincent', 'Ben,Ken,Vincent', '300'])
const plainWithSplit = recordCells(
  [
    {
      payerId: 'p1',
      beneficiaryIds: ['p3', 'p2', 'p1'],
      amount: '600',
      splits: [
        { id: 's1', beneficiaryIds: ['p1'], amount: 300, amountText: '300' },
        { id: 's2', beneficiaryIds: ['p2'], amount: 100, amountText: '100' },
        { id: 's3', beneficiaryIds: ['p3'], amount: 200, amountText: '200' },
      ],
    },
  ],
  [
    { id: 'p1', name: 'Vincent' },
    { id: 'p2', name: 'Ben' },
    { id: 'p3', name: 'Patrick' },
  ],
)[0]
assert.deepEqual(plainWithSplit.slice(0, 3), ['Vincent', 'Ben(100),Patrick(200),Vincent(300)', '600'])

/* ---------- 金額輸入只收數字、以及「多久以前」 ---------- */
assert.equal(toAmountText('123'), '123')
assert.equal(toAmountText('12a3'), '123', '字母要去掉')
assert.equal(toAmountText('1,234.56'), '1234.56', '逗號要去掉')
assert.equal(toAmountText('NT$ 12.30'), '12.30')
assert.equal(toAmountText('-5'), '5', '負號要去掉')
assert.equal(toAmountText('1.2.3'), '1.23', '只留第一個小數點')
assert.equal(toAmountText('12.'), '12.', '打到一半的小數點要留著')
assert.equal(toAmountText(''), '')
assert.equal(toAmountText('中文'), '')

const NOW = new Date('2026-09-23T20:00:00').getTime()
assert.equal(relativeTime(NOW - 30 * 1000, NOW), '剛剛')
assert.equal(relativeTime(NOW - 5 * 60000, NOW), '5 分鐘前')
assert.equal(relativeTime(NOW - 3 * 3600000, NOW), '3 小時前')
assert.equal(relativeTime(new Date('2026-09-22T09:00:00').getTime(), NOW), '昨天')
assert.equal(relativeTime(new Date('2026-09-21T23:00:00').getTime(), NOW), '前天')
assert.equal(relativeTime(new Date('2026-09-18T10:00:00').getTime(), NOW), '5 天前')
assert.equal(relativeTime(new Date('2026-08-01T10:00:00').getTime(), NOW), '2026-08-01')
assert.equal(relativeTime(0, NOW), '')
assert.equal(relativeTime(new Date('2026-09-23T01:00:00').getTime(), NOW), '19 小時前', '今天的稍早算小時前')

/* ---------- 匯出前檢查：必填欄位 ---------- */
/* 預設：五個欄位全部勾選、沒有 N選M 群組 → 每一欄都要填 */
const complete = {
  payerId: 'p1',
  beneficiaryIds: ['p2'],
  amount: '128.5',
  paidAtText: '2026-09-11 23:52',
  note: '午餐',
}
assert.deepEqual(missingFields(complete), [], '都填好了就不該有缺')
assert.deepEqual(missingFields({ ...complete, note: '' }), ['備注'], '預設沒有二選一，備注是必填')
assert.deepEqual(missingFields({ ...complete, paidAtText: '' }), ['付款時間'])
assert.deepEqual(missingFields({ ...complete, paidAtText: '   ' }), ['付款時間'], '只有空白不算填了')
assert.deepEqual(missingFields({ ...complete, payerId: '' }), ['付錢人'])
assert.deepEqual(missingFields({ ...complete, beneficiaryIds: [] }), ['受益人'])
assert.deepEqual(missingFields({ ...complete, amount: '' }), ['錢'])
assert.deepEqual(missingFields({ ...complete, amount: '  ' }), ['錢'])
assert.deepEqual(missingFields({ payerId: '', beneficiaryIds: [], amount: '', paidAtText: '', note: '' }), [
  '付錢人',
  '受益人',
  '錢',
  '付款時間',
  '備注',
])
/* 沒有圖片的記錄（手動新增）一樣只看這些規則 */
assert.deepEqual(missingFields({ ...complete, file: null, url: '' }), [])
assert.deepEqual(missingFields(null), [])

/* 自己加的 N選M 群組：被群組管到的欄位改由群組決定要填幾個 */
const timeOrNote = { checked: [...FIELD_KEYS], groups: [{ id: 'g', fields: ['paidAt', 'note'], min: 1 }] }
assert.deepEqual(missingFields({ ...complete, note: '' }, timeOrNote), [], '付款時間與備注二選一：有時間就過關')
assert.deepEqual(missingFields({ ...complete, paidAtText: '', note: '午餐' }, timeOrNote), [], '有備注也過關')
assert.deepEqual(missingFields({ ...complete, paidAtText: '', note: '' }, timeOrNote), ['付款時間或備注'])

const exportList = [
  { id: 'a', fileName: 'a.png', ...complete },
  { id: 'b', fileName: 'b.png', ...complete, amount: '' },
  { id: 'c', fileName: 'c.png', ...complete, payerId: '' },
  { id: 'd', fileName: 'd.png', ...complete, amount: '', paidAtText: '', note: '' },
]
const bad = findIncomplete(exportList, (r) => `本機-${r.id}`)
assert.equal(bad.length, 3, '只有三筆沒填完')
assert.equal(bad[0].label, '本機-b')
assert.deepEqual(bad[0].missing, ['錢'])
assert.deepEqual(bad[1].missing, ['付錢人'])
assert.deepEqual(bad[2].missing, ['錢', '付款時間', '備注'])
assert.match(incompleteMessage(bad), /本機-d：缺 錢、付款時間、備注/)
assert.match(incompleteMessage(bad, 1), /還有 2 筆/)
assert.equal(findIncomplete(exportList.filter((r) => r.id === 'a')).length, 0)

/* ---------- 匯出檢查：規則可以自己改（勾選框 ＋ N選M 群組） ---------- */
assert.deepEqual(normalizeRules(null), DEFAULT_EXPORT_RULES, '沒有設定就用預設規則')
assert.deepEqual(DEFAULT_EXPORT_RULES.groups, [], '預設沒有 N選M 群組')
assert.deepEqual(normalizeRules({ checked: ['payer'], groups: [] }), { checked: ['payer'], groups: [] })
/* 存下來的正好是舊版那個預設群組 → 換成新預設（沒有群組） */
assert.deepEqual(
  normalizeRules({
    checked: [...FIELD_KEYS],
    groups: [{ id: 'default-group', fields: ['paidAt', 'note'], min: 1 }],
  }),
  { checked: [...FIELD_KEYS], groups: [] },
  '舊版的預設群組不該再被帶回來',
)
/* 但自己加的群組要留著（就算欄位一樣，只要勾選不是全選就不是那個舊預設） */
assert.deepEqual(
  normalizeRules({ checked: ['paidAt', 'note'], groups: [{ id: 'mine', fields: ['paidAt', 'note'], min: 1 }] }),
  { checked: ['paidAt', 'note'], groups: [{ id: 'mine', fields: ['paidAt', 'note'], min: 1 }] },
)
assert.deepEqual(
  normalizeRules({ checked: [...FIELD_KEYS], groups: [{ id: 'mine', fields: ['paidAt', 'note'], min: 2 }] }),
  { checked: [...FIELD_KEYS], groups: [{ id: 'mine', fields: ['paidAt', 'note'], min: 2 }] },
  'min 不一樣就不是舊預設',
)
const messyRules = normalizeRules({ checked: ['payer', '亂寫'], groups: [{ fields: ['payer', '沒有的欄位'], min: 5 }] })
assert.deepEqual(messyRules.checked, ['payer'], '不認識的欄位要忽略')
assert.deepEqual(messyRules.groups.map((g) => ({ fields: g.fields, min: g.min })), [{ fields: ['payer'], min: 1 }], 'min 不能超過欄位數')
assert.equal(describeRules(DEFAULT_EXPORT_RULES), '付錢人・受益人・錢・付款時間・備注')
assert.equal(
  describeRules({ checked: ['payer', 'paidAt', 'note'], groups: [{ id: 'g', fields: ['paidAt', 'note'], min: 2 }] }),
  '付錢人・付款時間、備注 至少 2 個',
)
assert.equal(describeRules({ checked: [], groups: [] }), '不檢查')

/* 舊版設定（下拉選單那個版本）要能轉過來 */
const migrated = normalizeRules({ payer: 'require', beneficiary: 'require', amount: 'require', timeNote: 'one' })
assert.deepEqual(migrated.checked, ['payer', 'beneficiary', 'amount', 'paidAt', 'note'])
assert.deepEqual(migrated.groups.map((g) => ({ fields: g.fields, min: g.min })), [{ fields: ['paidAt', 'note'], min: 1 }])
assert.deepEqual(normalizeRules({ payer: 'require', timeNote: 'both' }), {
  checked: ['payer', 'paidAt', 'note'],
  groups: [],
})
assert.deepEqual(normalizeRules({ payer: 'off', beneficiary: 'off', amount: 'off', timeNote: 'off' }), {
  checked: [],
  groups: [],
})

const blank = { payerId: '', beneficiaryIds: [], amount: '', paidAtText: '', note: '' }
/* 什麼都不勾 → 什麼都不缺 */
assert.deepEqual(missingFields(blank, { checked: [], groups: [] }), [])
/* 只勾錢 */
assert.deepEqual(missingFields(blank, { checked: ['amount'], groups: [] }), ['錢'])
/* 預設規則：五個欄位都要填 */
assert.deepEqual(missingFields(blank), ['付錢人', '受益人', '錢', '付款時間', '備注'])
/* 補了付款時間還是缺備注（預設沒有二選一） */
assert.deepEqual(missingFields({ ...blank, paidAtText: '2026-09-11 23:52' }), ['付錢人', '受益人', '錢', '備注'])
/* 自己加的二選一群組：放進群組的欄位不再個別要求 */
assert.deepEqual(
  missingFields({ ...blank, note: '午餐' }, timeOrNote),
  ['付錢人', '受益人', '錢'],
)
/* 群組要求兩個都要 */
assert.deepEqual(
  missingFields(
    { ...blank, note: '午餐' },
    { checked: ['paidAt', 'note'], groups: [{ id: 'g', fields: ['paidAt', 'note'], min: 2 }] },
  ),
  ['付款時間、備注 至少 2 個'],
)
/* 同一個欄位可以同時在兩個群組：兩組都要成立 */
assert.deepEqual(
  missingFields(blank, {
    checked: ['payer', 'note'],
    groups: [
      { id: 'g1', fields: ['payer', 'note'], min: 1 },
      { id: 'g2', fields: ['payer', 'note'], min: 2 },
    ],
  }),
  ['付錢人或備注', '付錢人、備注 至少 2 個'],
)
/* 沒勾選的欄位不會留在群組裡（等於不檢查） */
assert.deepEqual(
  missingFields(blank, { checked: [], groups: [{ id: 'g', fields: ['paidAt', 'note'], min: 1 }] }),
  [],
)

/* 單筆「不用檢查」：findIncomplete 要跳過它 */
const flagged = [
  { id: 'x', fileName: 'x.png', ...blank, checkExport: false },
  { id: 'y', fileName: 'y.png', ...blank },
]
const flaggedBad = findIncomplete(flagged, (r) => r.fileName, DEFAULT_EXPORT_RULES)
assert.equal(flaggedBad.length, 1, '設定成不用檢查的那一筆要跳過')
assert.equal(flaggedBad[0].label, 'y.png')

/* ---------- 多張圖片：主要圖片與附加圖片的排列 ---------- */
const imgRec = {
  fileName: 'IMG_1.PNG',
  file: { tag: 'MAIN' },
  url: 'blob:main',
  hash: 'h-main',
  fileTime: 111,
  fileTimeSource: 'exif',
  extraImages: [
    { id: 'e1', file: { tag: 'E1' }, url: 'blob:e1', fileName: 'IMG_2.PNG', hash: 'h-e1', fileTime: 222, fileTimeSource: 'file' },
    { id: 'e2', file: { tag: 'E2' }, url: 'blob:e2', fileName: 'IMG_3.PNG', hash: 'h-e2', fileTime: 333, fileTimeSource: 'file' },
  ],
}
assert.equal(imageCount(imgRec), 3)
assert.deepEqual(imageHashes(imgRec), ['h-main', 'h-e1', 'h-e2'])
assert.deepEqual(recordImages(imgRec).map((i) => i.id), [MAIN_ID, 'e1', 'e2'])
assert.equal(recordImages(imgRec)[0].isMain, true)
assert.equal(recordImages(imgRec)[1].isMain, false)
assert.equal(imageCount({ fileName: 'x', url: '', file: null }), 0, '沒有圖片就沒有清單')

/* 換縮圖：e1 變主要圖片，原來的主要圖片退到附加圖片最前面，記錄的檔名不變 */
const promoted = promoteImage(imgRec, 'e1')
assert.equal(promoted.main.url, 'blob:e1')
assert.equal(promoted.main.fileName, 'IMG_1.PNG', '換縮圖不會改記錄的檔名')
assert.equal(promoted.main.hash, 'h-e1')
assert.equal(promoted.main.fileTime, 222)
assert.deepEqual(promoted.extras.map((i) => i.url), ['blob:main', 'blob:e2'], '原來的主要圖片排最前面')
assert.notEqual(promoted.extras[0].id, MAIN_ID, '退下來的圖片要有自己的 id')
assert.equal(imgRec.url, 'blob:main', '不要改到原本的 record')
assert.equal(promoteImage(imgRec, MAIN_ID).main.url, 'blob:main', '已經是主要圖片就不動')
assert.equal(promoteImage(imgRec, 'nope').extras.length, 2, '找不到就原樣回傳')

/* 刪掉附加圖片 */
const removedExtra = removeImage(imgRec, 'e2')
assert.equal(removedExtra.main.url, 'blob:main')
assert.deepEqual(removedExtra.extras.map((i) => i.id), ['e1'])
assert.equal(removedExtra.removed.url, 'blob:e2')

/* 刪掉主要圖片：第一張附加圖片遞補，記錄的檔名一樣不變 */
const removedMain = removeImage(imgRec, MAIN_ID)
assert.equal(removedMain.main.url, 'blob:e1')
assert.equal(removedMain.main.fileName, 'IMG_1.PNG')
assert.deepEqual(removedMain.extras.map((i) => i.id), ['e2'])
assert.equal(removedMain.removed.url, 'blob:main')

/* 只有一張附加圖片時刪掉它 → 變成無圖 */
const onlyExtra = { fileName: 'a.png', file: null, url: '', hash: '', extraImages: [{ id: 'e1', file: { tag: 'E1' }, url: 'blob:e1', hash: 'h' }] }
const removedLast = removeImage(onlyExtra, 'e1')
assert.equal(removedLast.main.url, '')
assert.deepEqual(removedLast.extras, [])
assert.equal(removedLast.removed.url, 'blob:e1')

/* 重複圖片的比對：主要圖片與附加圖片都要算 */
const ownerList = [imgRec, { id: 'r2', hash: '', extraImages: [] }]
assert.equal(findImageOwner(ownerList, 'h-main').imageId, MAIN_ID)
assert.equal(findImageOwner(ownerList, 'h-e1').imageId, 'e1')
assert.equal(findImageOwner(ownerList, 'h-e1').record.fileName, 'IMG_1.PNG')
assert.equal(findImageOwner(ownerList, 'nope'), null)
assert.equal(findImageOwner(ownerList, ''), null)

/* ---------- 看圖標記：位置用相對座標、大小用倍率 ---------- */
const personA = { id: 'p-a', name: 'Vincent' }
const pm = createPersonMark(personA, 0.25, 0.75)
assert.equal(pm.kind, PERSON_MARK)
assert.equal(pm.personId, 'p-a')
assert.equal(pm.personName, 'Vincent')
assert.equal(pm.x, 0.25)
assert.equal(pm.y, 0.75)
assert.equal(pm.scale, 1)
assert.equal(pm.color, markColorFor('p-a'))
assert.ok(MARK_COLORS.includes(pm.color))
assert.equal(markColorFor('p-a'), markColorFor('p-a'), '同一個人物永遠同一個顏色')
assert.equal(markLabel(pm, [personA]), 'Vincent')
assert.equal(markLabel(pm, []), 'Vincent', '人物不在清單裡就用當時記下的名字')
assert.equal(markLabel(pm, [{ id: 'p-a', name: 'Vincent W' }]), 'Vincent W', '人物改名後標記跟著顯示新名字')

const tm = createTextMark('  晚餐 AA  ', 0.5, 0.5)
assert.equal(tm.kind, TEXT_MARK)
assert.equal(tm.text, '晚餐 AA')
assert.equal(markLabel(tm, []), '晚餐 AA')
assert.equal(tm.opacity, DEFAULT_MARK_OPACITY, '新標記預設完全不透明')
assert.equal(pm.opacity, DEFAULT_MARK_OPACITY)

/* 透明化（1～100）：限制在範圍內，壞值回到 100 */
assert.equal(clampMarkOpacity(1), MIN_MARK_OPACITY)
assert.equal(clampMarkOpacity(100), MAX_MARK_OPACITY)
assert.equal(clampMarkOpacity(37.6), 38, '四捨五入到整數')
assert.equal(clampMarkOpacity(0), MIN_MARK_OPACITY)
assert.equal(clampMarkOpacity(-20), MIN_MARK_OPACITY)
assert.equal(clampMarkOpacity(999), MAX_MARK_OPACITY)
assert.equal(clampMarkOpacity('abc'), DEFAULT_MARK_OPACITY)
assert.equal(clampMarkOpacity(undefined), DEFAULT_MARK_OPACITY)
const faded = setMarkOpacity(createTextMark('淡一點', 0.4, 0.4), 30)
assert.equal(faded.opacity, 30)
assert.equal(setMarkOpacity(faded, 200).opacity, MAX_MARK_OPACITY)
assert.equal(normalizeMark({ ...tm, opacity: 0 }).opacity, MIN_MARK_OPACITY)
assert.equal(normalizeMark({ ...tm, opacity: 250 }).opacity, MAX_MARK_OPACITY)
assert.equal(normalizeMark({ ...tm, opacity: 'oops' }).opacity, DEFAULT_MARK_OPACITY)
assert.equal(normalizeMark({ kind: 'text', text: '舊資料沒有透明化', x: 0.5, y: 0.5 }).opacity, 100)
assert.equal(createTextMark('   ', 0.5, 0.5), null, '空白文字不能加')
assert.equal(createTextMark('x'.repeat(100), 0.5, 0.5).text.length, MARK_TEXT_MAX, '文字太長會截短')

/* 位置一定在圖片範圍內（0～1），倍率限制在 0.5～6 */
const clampedMark = normalizeMark({
  id: 'm1',
  kind: 'person',
  personId: 'p-a',
  personName: 'Vincent',
  x: 1.8,
  y: -0.4,
  scale: 99,
})
assert.equal(clampedMark.x, 1)
assert.equal(clampedMark.y, 0)
assert.equal(clampedMark.scale, MAX_MARK_SCALE)
assert.equal(normalizeMark({ kind: 'person', personId: 'p-a', scale: 0.01 }).scale, MIN_MARK_SCALE)
assert.equal(normalizeMark({ kind: 'nope' }), null)
assert.equal(normalizeMark({ kind: 'text', text: '' }), null)
assert.equal(normalizeMark({ kind: 'person' }), null, '人物標記一定要有 id 或名字')
assert.equal(normalizeMark({ kind: 'text', text: 'ok', x: 'abc', y: null }).x, 0.5, '壞座標回到圖片中央')
assert.deepEqual(normalizeMarks(null), [])
assert.deepEqual(normalizeMarks([null, 1, 'x']), [])
const dedupedMarks = normalizeMarks([
  { id: 'dup', kind: 'text', text: 'A', x: 0.1, y: 0.1 },
  { id: 'dup', kind: 'text', text: 'B', x: 0.2, y: 0.2 },
])
assert.equal(dedupedMarks.length, 2)
assert.notEqual(dedupedMarks[0].id, dedupedMarks[1].id, '重複的 id 要重新編一個')

/* 拖曳移動：位移換成相對座標，拖出圖片外會被擋在邊緣 */
const moving = createPersonMark(personA, 0.5, 0.5)
moveMarkBy(moving, 0.5, 0.5, 100, -50, 400, 200)
assert.equal(moving.x, 0.75)
assert.equal(moving.y, 0.25)
moveMarkBy(moving, 0.5, 0.5, 9999, 9999, 400, 200)
assert.equal(moving.x, 1)
assert.equal(moving.y, 1)
assert.equal(moveMarkBy(moving, 0.5, 0.5, 10, 10, 0, 0).x, 1, '寬高是 0 就不動')

/* 縮放：按鈕倍率與拖圓點的距離比例 */
const sizing = createTextMark('放大我', 0.5, 0.5)
scaleMarkByFactor(sizing, 1.15)
assert.equal(sizing.scale, 1.15)
scaleMarkByFactor(sizing, 100)
assert.equal(sizing.scale, MAX_MARK_SCALE)
scaleMarkByFactor(sizing, 0.0001)
assert.equal(sizing.scale, MIN_MARK_SCALE)
sizing.scale = 1
scaleMarkFromDistance(sizing, 1, 40, 80)
assert.equal(sizing.scale, 2)
scaleMarkFromDistance(sizing, 1, 40, 20)
assert.equal(sizing.scale, 0.5)
assert.equal(scaleMarkFromDistance(sizing, 1, 0, 50).scale, 0.5, '起始距離是 0 就不動')

/* 標記跟著圖片走：換縮圖／刪圖片時，標記跟著那一張圖一起搬，不會留在別張圖上 */
const marksRec = {
  fileName: 'm.png',
  file: { tag: 'M' },
  url: 'blob:main',
  hash: 'hm',
  marks: [createPersonMark(personA, 0.2, 0.3, 'mark-main')],
  extraImages: [
    {
      id: 'e1',
      file: { tag: 'E1' },
      url: 'blob:e1',
      fileName: 'm-2.png',
      hash: 'he1',
      marks: [createTextMark('第二張', 0.6, 0.6, 'mark-e1')],
    },
  ],
}
assert.equal(recordImages(marksRec)[0].marks[0].id, 'mark-main')
assert.equal(recordImages(marksRec)[1].marks[0].text, '第二張')
const promotedMarks = promoteImage(marksRec, 'e1')
assert.equal(promotedMarks.main.marks[0].id, 'mark-e1', '換成主要圖片後，標記跟著那張圖')
assert.equal(promotedMarks.extras[0].marks[0].id, 'mark-main')
assert.notEqual(promotedMarks.main.marks, marksRec.extraImages[0].marks, '標記陣列是複製的，不要共用')
assert.equal(marksRec.marks[0].id, 'mark-main', '不要改到原本的 record')
const removedMarks = removeImage(marksRec, 'main')
assert.equal(removedMarks.main.marks[0].id, 'mark-e1', '刪掉主要圖片後，遞補的那張帶著自己的標記')
const removedAllMarks = removeImage({ ...marksRec, extraImages: [] }, 'main')
assert.deepEqual(removedAllMarks.main.marks, [], '圖片都刪光，標記也一起清空')

/* ---------- 標記顏色：7 色＋自訂色（標記底色與文字顏色分開） ---------- */
assert.equal(PICKER_COLORS.length, 7, '顏色選擇盤是 7 色')
assert.ok(PICKER_COLORS.every((c) => /^#[0-9a-f]{6}$/.test(c)))
assert.equal(normalizeHexColor('#ABC'), '#aabbcc', '3 碼色會展開')
assert.equal(normalizeHexColor('#12AB34'), '#12ab34', '大寫轉小寫')
assert.equal(normalizeHexColor('red'), '', '不是色碼就回傳空字串')
assert.equal(normalizeHexColor(''), '')
assert.equal(pm.textColor, DEFAULT_PERSON_TEXT_COLOR, '人物標記預設白字')
assert.equal(tm.color, DEFAULT_TEXT_BG, '文字標記預設淡黃底')
assert.equal(tm.textColor, DEFAULT_TEXT_COLOR, '文字標記預設深色字')

const colored = createPersonMark(personA, 0.4, 0.4)
setMarkColor(colored, '#123456', 'mark')
assert.equal(colored.color, '#123456', '可以改標記底色')
assert.equal(colored.textColor, DEFAULT_PERSON_TEXT_COLOR, '改底色不會動到文字顏色')
setMarkColor(colored, '#FFF', 'text')
assert.equal(colored.textColor, '#ffffff', '可以改文字顏色（3 碼色展開）')
assert.equal(colored.color, '#123456', '改文字顏色不會動到標記底色')
setMarkColor(colored, 'not-a-color', 'mark')
assert.equal(colored.color, '#123456', '無效色碼忽略')

const coloredText = setMarkColor(createTextMark('改色', 0.5, 0.5), '#d64545', 'mark')
setMarkColor(coloredText, '#ffffff', 'text')
assert.equal(coloredText.color, '#d64545')
assert.equal(coloredText.textColor, '#ffffff')

/* 舊資料沒有 textColor、文字標記沒有 color → 自動補預設值；壞色碼回到預設 */
const legacyTextMark = normalizeMark({ kind: 'text', text: '舊的', x: 0.5, y: 0.5 })
assert.equal(legacyTextMark.color, DEFAULT_TEXT_BG)
assert.equal(legacyTextMark.textColor, DEFAULT_TEXT_COLOR)
const badColorMark = normalizeMark({
  id: 'bad',
  kind: 'person',
  personId: 'p-a',
  personName: 'Vincent',
  color: 'oops',
  textColor: 'nope',
})
assert.equal(badColorMark.color, markColorFor('p-a'), '壞掉的底色回到人物預設色')
assert.equal(badColorMark.textColor, DEFAULT_PERSON_TEXT_COLOR, '壞掉的文字顏色回到預設白')
/* 備份來回要保留自訂色 */
const colorBackup = await toBackup(
  [
    {
      name: '',
      defaultCurrency: '',
      persons: [personA],
      records: [
        {
          ...makeRecord({ id: 'r-color', hash: 'h-color' }),
          marks: [setMarkColor(setMarkColor(createTextMark('彩色', 0.5, 0.5, 'cm1'), '#112233', 'mark'), '#ffeedd', 'text')],
        },
      ],
    },
  ],
  encode,
)
const colorRestored = await fromBackup(colorBackup, decode)
assert.equal(colorRestored.records[0].marks[0].color, '#112233')
assert.equal(colorRestored.records[0].marks[0].textColor, '#ffeedd')

/* 新標記的預設外觀：55%、紅底、白字（可在設定頁改）；缺值或壞值回到這組預設 */
assert.equal(DEFAULT_NEW_MARK_OPACITY, 55)
assert.equal(DEFAULT_NEW_MARK_COLOR, '#d64545')
assert.equal(DEFAULT_NEW_MARK_TEXT_COLOR, '#ffffff')
assert.deepEqual(normalizeMarkDefaults(undefined), { opacity: 55, color: '#d64545', textColor: '#ffffff' })
assert.deepEqual(normalizeMarkDefaults(null), { opacity: 55, color: '#d64545', textColor: '#ffffff' })
assert.deepEqual(normalizeMarkDefaults({}), { opacity: 55, color: '#d64545', textColor: '#ffffff' })
assert.deepEqual(normalizeMarkDefaults({ opacity: 80, color: '#2f6fdc', textColor: '#FFF' }), {
  opacity: 80,
  color: '#2f6fdc',
  textColor: '#ffffff',
})
assert.equal(normalizeMarkDefaults({ opacity: 0 }).opacity, 1, '低於 1 拉回 1')
assert.equal(normalizeMarkDefaults({ opacity: 200 }).opacity, 100, '高於 100 拉回 100')
assert.equal(normalizeMarkDefaults({ opacity: '' }).opacity, 55, '空字串回到預設 55')
assert.equal(normalizeMarkDefaults({ opacity: 'abc' }).opacity, 55)
assert.equal(normalizeMarkDefaults({ opacity: 72.6 }).opacity, 73, '四捨五入')
assert.equal(normalizeMarkDefaults({ color: 'oops' }).color, '#d64545')
assert.equal(normalizeMarkDefaults({ textColor: 'nope' }).textColor, '#ffffff')
assert.equal(normalizeMarkDefaults({ color: '#abc' }).color, '#aabbcc')

/* ---------- 金額運算式（+ - * / 括號） ---------- */
const ev = (text) => evalAmountExpression(text)
assert.equal(ev('100').value, 100)
assert.equal(ev(' 12.5 ').value, 12.5)
assert.equal(ev('100+50').value, 150)
assert.equal(ev('2+3*4').value, 14, '先乘除後加減')
assert.equal(ev('(2+3)*4').value, 20, '括號優先')
assert.equal(ev('300/3').value, 100)
assert.equal(ev('10-2-3').value, 5, '左結合')
assert.equal(ev('100/3').value, 33.33, '四捨五入到小數 2 位')
assert.equal(ev('-5+15').value, 10, '負號')
assert.equal(ev('-(2+3)*2').value, -10, '括號前負號')
assert.equal(ev('（100＋50）×2÷3').value, 100, '全形括號與 × ÷ ＋')
assert.equal(ev('1,000+200').value, 1200, '千分位逗號')
assert.equal(ev('.5*4').value, 2)
assert.equal(ev('').ok, false, '空字串無效')
assert.equal(ev('   ').ok, false)
assert.equal(ev('abc').ok, false)
assert.equal(ev('1+').ok, false)
assert.equal(ev('(1+2').ok, false, '括號沒關')
assert.equal(ev('1+2)').ok, false)
assert.equal(ev('1..2').ok, false)
assert.equal(ev('10/0').ok, false, '除以 0 無效')
assert.equal(ev('1+2abc').ok, false, '後面有怪字')
assert.equal(formatAmount(50.5), '50.5')
assert.equal(formatAmount(90), '90')
assert.equal(formatAmount(33.33), '33.33')
assert.equal(formatAmount(33.330000000000002), '33.33')
assert.equal(formatAmount(0), '0')
assert.equal(targetAmount('300'), 300)
assert.equal(targetAmount(''), 0)
assert.equal(targetAmount('abc'), 0)

/* ---------- 分配：平分、合計、驗證 ---------- */
const share3 = splitRowShares({ beneficiaryIds: ['a', 'b', 'c'], amount: 100 })
assert.deepEqual(
  share3.map((s) => s.amount),
  [33.33, 33.33, 33.33],
  '100 平分 3 人：每人四捨五入到小數 2 位（33.33）',
)
assert.deepEqual(
  splitRowShares({ beneficiaryIds: ['a', 'b', 'c'], amount: 20 }).map((s) => s.amount),
  [6.67, 6.67, 6.67],
  '20 平分 3 人 → 每人 6.67（匯出範例的 20+6.67）',
)
assert.deepEqual(
  splitRowShares({ beneficiaryIds: ['a', 'b'], amount: 0.05 }).map((s) => s.amount),
  [0.03, 0.03],
)
assert.deepEqual(splitRowShares({ beneficiaryIds: [], amount: 100 }), [])

const exampleSplits = [
  { id: 's1', beneficiaryIds: ['vin'], amountText: '90', amount: 90, content: '' },
  { id: 's2', beneficiaryIds: ['ben'], amountText: '70', amount: 70, content: '' },
  { id: 's3', beneficiaryIds: ['ken'], amountText: '140', amount: 140, content: '' },
]
assert.deepEqual(beneficiaryTotals(exampleSplits), { vin: 90, ben: 70, ken: 140 })
assert.equal(splitTotal(exampleSplits), 300)

/* 運算式寫在金額欄：100+50 → 150，合計用算出來的值 */
const draft = [
  { id: 'r1', beneficiaryIds: ['vin'], amountText: '100+50', content: 'a' },
  { id: 'r2', beneficiaryIds: ['ben'], amountText: '(200-50)/2', content: 'b' },
  { id: 'r3', beneficiaryIds: ['ken'], amountText: '75', content: '' },
]
const v1 = validateSplitDraft(draft, '300')
assert.equal(v1.allValid, true)
assert.equal(v1.rows[0].eval.value, 150)
assert.equal(v1.rows[1].eval.value, 75)
assert.equal(v1.total, 300)
assert.equal(v1.diff, 0)
assert.equal(v1.matches, true, '總和等於付款金額才可以儲存')
assert.deepEqual(v1.perPerson, { vin: 150, ben: 75, ken: 75 })

/* 總和不等於付款金額 → 不能儲存，差額算給使用者看 */
const v2 = validateSplitDraft([{ id: 'r1', beneficiaryIds: ['vin'], amountText: '200' }], '300')
assert.equal(v2.matches, false)
assert.equal(v2.diff, -100, '尚差 100')
const v3 = validateSplitDraft([{ id: 'r1', beneficiaryIds: ['vin'], amountText: '400' }], '300')
assert.equal(v3.matches, false)
assert.equal(v3.diff, 100, '超出 100')

/* 任何一列無效（金額格式錯／沒選受益人）都不能儲存；負數與 0 都接受 */
assert.equal(validateSplitDraft([{ id: 'r1', beneficiaryIds: ['vin'], amountText: 'abc' }], '300').allValid, false)
assert.equal(validateSplitDraft([{ id: 'r1', beneficiaryIds: [], amountText: '300' }], '300').allValid, false)
const negDraft = validateSplitDraft(
  [
    { id: 'r1', beneficiaryIds: ['vin'], amountText: '400' },
    { id: 'r2', beneficiaryIds: ['ben'], amountText: '5-10' },
    { id: 'r3', beneficiaryIds: ['ken'], amountText: '-95' },
  ],
  '300',
)
assert.equal(negDraft.allValid, true, '負數分配列也算有效')
assert.equal(negDraft.total, 300)
assert.equal(negDraft.matches, true, '400 + (-5) + (-95) = 300（付款金額）')
assert.deepEqual(negDraft.perPerson, { vin: 400, ben: -5, ken: -95 })
assert.equal(
  validateSplitDraft([{ id: 'r1', beneficiaryIds: ['vin'], amountText: '0' }], '0').allValid,
  true,
  '0 也是有效金額',
)
/* 有列沒填好（例如金額打了但沒選受益人）時，誤差金額還是用畫面上打的金額來算 */
const missingBen = validateSplitDraft(
  [
    { id: 'r1', beneficiaryIds: ['vin'], amountText: '300' },
    { id: 'r2', beneficiaryIds: [], amountText: '20' },
  ],
  '300',
)
assert.equal(missingBen.allValid, false)
assert.equal(missingBen.total, 320, '打出來的金額先算進合計')
assert.equal(missingBen.diff, 20, '誤差金額：超出 20')
assert.equal(missingBen.perPerson.vin, 300, '受益人的小計只算填好的列')
assert.equal(missingBen.matches, false)
assert.equal(validateSplitDraft([{ id: 'r1', beneficiaryIds: ['vin'], amountText: '' }], '300').allValid, false)
assert.equal(validateSplitDraft([], '').matches, true, '沒有付款金額、沒有分配列：可以清空')
assert.equal(validateSplitDraft([], '300').matches, false, '有付款金額但沒有分配列：不能儲存（尚差 300）')
/* 一列多選受益人：平分後計入每位受益人 */
const shared = validateSplitDraft([{ id: 'r1', beneficiaryIds: ['ben', 'ken'], amountText: '100' }], '100')
assert.equal(shared.matches, true)
assert.deepEqual(shared.perPerson, { ben: 50, ken: 50 })

/* 第一次打開：平均分配預填，總和一定等於付款金額 */
const pre = equalSplitRows('100', ['vin', 'ben', 'ken'])
assert.deepEqual(pre.map((r) => r.amountText), ['33.34', '33.33', '33.33'])
assert.equal(validateSplitDraft(pre, '100').matches, true, '預填平均分配直接就是平衡的')
assert.deepEqual(equalSplitRows('300', ['vin', 'ben']).map((r) => r.amountText), ['150', '150'])
assert.deepEqual(equalSplitRows('', ['vin']).map((r) => r.amountText), [''], '沒有付款金額時金額留空')
assert.deepEqual(equalSplitRows('300', []), [])

/* 匯出拆分：付錢人自己省略；同一位受益人的多筆分配合併成一列（parts 記份額與內容） */
assert.deepEqual(
  exportSplitRows({ payerId: 'vin', splits: exampleSplits }),
  [
    { personId: 'ben', amount: 70, parts: [{ amount: 70, content: '' }] },
    { personId: 'ken', amount: 140, parts: [{ amount: 140, content: '' }] },
  ],
  '付錢人 Vincent 自己那一筆省略',
)
assert.deepEqual(
  exportSplitRows({ payerId: 'ben', splits: exampleSplits }),
  [
    { personId: 'vin', amount: 90, parts: [{ amount: 90, content: '' }] },
    { personId: 'ken', amount: 140, parts: [{ amount: 140, content: '' }] },
  ],
)
const mergedExample = exportSplitRows({
  payerId: 'vin',
  splits: [
    { id: 'm1', beneficiaryIds: ['vin'], amount: 50, content: 'A物品' },
    { id: 'm2', beneficiaryIds: ['ben'], amount: 20, content: 'B物品' },
    { id: 'm3', beneficiaryIds: ['ken'], amount: 10, content: 'C物品' },
    { id: 'm4', beneficiaryIds: ['vin', 'ben', 'ken'], amount: 20, content: 'D物品' },
  ],
})
assert.deepEqual(
  mergedExample.map((r) => ({ personId: r.personId, amount: r.amount, parts: r.parts })),
  [
    { personId: 'ben', amount: 26.67, parts: [{ amount: 20, content: 'B物品' }, { amount: 6.67, content: 'D物品' }] },
    { personId: 'ken', amount: 16.67, parts: [{ amount: 10, content: 'C物品' }, { amount: 6.67, content: 'D物品' }] },
  ],
  '同一受益人合併成一列；Vincent（付款人）省略',
)
assert.equal(
  splitExportNote('廢水', mergedExample[0].parts, 'ABC', 1, 2),
  '廢水{20+6.67} {B物品+D物品}{ABC1/2}',
)
assert.equal(
  splitExportNote('廢水', mergedExample[1].parts, 'ABC', 2, 2),
  '廢水{10+6.67} {C物品+D物品}{ABC2/2}',
)
assert.equal(splitExportNote('晚餐', [{ amount: 90, content: '' }], 'ABC', 1, 1), '晚餐{90}{ABC1/1}', '沒有內容時省略 {內容}')
assert.equal(splitExportNote('', [{ amount: 5, content: '' }]), '{5}', '沒有備注、沒有代碼')
assert.equal(
  splitExportNote('晚餐', [{ amount: 10, content: 'A' }, { amount: 5, content: 'A' }], 'ABC', 1, 1),
  '晚餐{10+5} {A}{ABC1/1}',
  '相同內容只列一次',
)
assert.match(randomShareCode(), /^[A-Z]{3}$/, '隨機碼是 3 位大寫字母')

/* 未完成的分配草稿：保留每一列原始輸入（包含無效/空的列），完成時只留有效列 */
const draftRows = normalizeSplitDraftRows([
  { id: 'd1', beneficiaryIds: ['a', 'a', 'b'], amountText: '20+', content: ' 未完成 ' },
  { id: 'd2', beneficiaryIds: [], amountText: '', content: '' },
  { id: 'd3', beneficiaryIds: ['c'], amountText: '30', content: '標記同步', billPersonId: 'c' },
  'bad',
])
assert.equal(draftRows.length, 3)
assert.deepEqual(draftRows[0].beneficiaryIds, ['a', 'b'])
assert.equal(draftRows[0].amountText, '20+', '保留原始（還沒填好）的金額字串')
assert.equal(draftRows[0].content, ' 未完成 ')
assert.deepEqual(draftRows[1].beneficiaryIds, [])
assert.equal(draftRows[2].billPersonId, 'c', '標記金額自動產生的列保留 billPersonId')
assert.deepEqual(normalizeSplitDraftRows(null), [])
assert.deepEqual(
  splitsFromDraftRows([
    { id: 'd1', beneficiaryIds: ['a'], amountText: '10+5', content: 'A' },
    { id: 'd2', beneficiaryIds: [], amountText: '20', content: 'B' },
    { id: 'd3', beneficiaryIds: ['b'], amountText: 'oops', content: 'C' },
  ]).map((s) => [s.id, s.amount, s.amountText, s.content]),
  [['d1', 15, '10+5', 'A']],
  '只留下有效列',
)
/* 由標記建立的分配列：完成／存檔後仍保留 billMarkId／billPersonId，才能雙向同步回標籤 */
const syncedSplit = splitsFromDraftRows([
  {
    id: 'd-bill',
    beneficiaryIds: ['p2'],
    amountText: '100',
    content: '晚餐',
    billMarkId: 'mark-1',
    billPersonId: 'p2',
  },
])[0]
assert.equal(syncedSplit.billMarkId, 'mark-1', '完成分配保留 billMarkId')
assert.equal(syncedSplit.billPersonId, 'p2', '完成分配保留 billPersonId')
assert.equal(normalizeSplit(syncedSplit).billMarkId, 'mark-1', '正規化也不丟掉同步鍵')
/* 備份／匯入：取消同步的標記 id 也要跟著保存 */
const unlinkBackup = await toBackup(
  [
    {
      name: '取消同步',
      defaultCurrency: '',
      persons: personList,
      records: [
        {
          ...makeRecord({ id: 'r-unlink', hash: 'h-unlink', amount: '300' }),
          allBeneficiariesSelected: true,
          unlinkedBillMarks: ['mark-1', 'mark-2', 'mark-1'],
        },
      ],
    },
  ],
  encode,
)
assert.deepEqual(unlinkBackup.sheets[0].records[0].unlinkedBillMarks, ['mark-1', 'mark-2'])
assert.deepEqual(
  (await fromBackup(unlinkBackup, decode)).records[0].unlinkedBillMarks,
  ['mark-1', 'mark-2'],
  '匯入後取消同步的標記 id 還在',
)
assert.deepEqual(legacy.records[0].unlinkedBillMarks, [], '舊備份沒有 unlinkedBillMarks → 空陣列')
/* 按「全選」後分配頁保持空白的意圖也要跟著備份來回 */
assert.equal(unlinkBackup.sheets[0].records[0].allBeneficiariesSelected, true)
assert.equal((await fromBackup(unlinkBackup, decode)).records[0].allBeneficiariesSelected, true)
assert.deepEqual(legacy.records[0].allBeneficiariesSelected, false)

/* 正規化：沒有受益人或金額不是有效數字的列丟掉；運算式會補算 amount，負數也保留 */
const normSplit = normalizeSplit({ id: 'x1', beneficiaryIds: ['a', 'a', 'b'], amountText: '10*5', content: ' 午餐 ' })
assert.deepEqual(normSplit.beneficiaryIds, ['a', 'b'])
assert.equal(normSplit.amount, 50)
assert.equal(normSplit.content, '午餐')
assert.equal(normalizeSplit({ beneficiaryIds: [], amount: 100 }), null)
assert.equal(normalizeSplit({ beneficiaryIds: ['a'], amount: -25.5 }).amount, -25.5, '負數金額會保留')
assert.equal(normalizeSplit({ beneficiaryIds: ['a'], amountText: '5-10' }).amount, -5)
assert.equal(normalizeSplit({ beneficiaryIds: ['a'], amountText: 'bad' }), null)
assert.deepEqual(normalizeSplits(null), [])
assert.equal(normalizeSplits([normSplit, { ...normSplit }]).length, 2)
assert.notEqual(normalizeSplits([normSplit, { ...normSplit }])[0].id, normalizeSplits([normSplit, { ...normSplit }])[1].id)

/* 主頁受益人變動：清掉已不是受益人的分配；整列沒人就刪掉 */
assert.deepEqual(
  pruneSplits(
    [
      { id: 's1', beneficiaryIds: ['a', 'b'], amount: 100, amountText: '100', content: '' },
      { id: 's2', beneficiaryIds: ['c'], amount: 50, amountText: '50', content: '' },
    ],
    ['a'],
  ).map((s) => [s.id, s.beneficiaryIds]),
  [['s1', ['a']]],
)
/* 合併／匯入對齊人物：分配列的人物 id 一起換 */
assert.deepEqual(
  remapSplitPersons(
    [
      { id: 's1', beneficiaryIds: ['old', 'x'], amount: 100 },
      { id: 's2', beneficiaryIds: ['old'], amount: 50 },
    ],
    new Map([['old', 'new']]),
  ).map((s) => s.beneficiaryIds),
  [['new', 'x'], ['new']],
)

/* ---------- 分享連結：生成的內容要能被自己解析回來 ---------- */
const madeQuery = buildShareQuery({
  persons: [{ name: 'Vincent' }, { name: 'Ben' }, { name: 'ben' }, { name: '  ' }],
  currency: 'cny',
  notes: [{ text: '吃_早餐' }, { text: '打車(去程)' }, { text: '吃_早餐' }],
})
assert.equal(
  madeQuery,
  'persons=Vincent%2CBen&currency=CNY&notes=%E5%90%83_%E6%97%A9%E9%A4%90%2C%E6%89%93%E8%BB%8A%28%E5%8E%BB%E7%A8%8B%29',
)
const madeParsed = parseShareParams(`?${madeQuery}`)
assert.deepEqual(madeParsed.names, ['Vincent', 'Ben'], '重複的人名（忽略大小寫）只留一個')
assert.equal(madeParsed.currency, 'CNY', '幣別會轉成大寫')
assert.deepEqual(madeParsed.notes, ['吃_早餐', '打車(去程)'])
/* 名稱裡有逗號會被拆開 → 生成時先把逗號換成空白 */
const commaName = parseShareParams(`?${buildShareQuery({ persons: [{ name: 'Ben,Ken' }] })}`)
assert.deepEqual(commaName.names, ['Ben Ken'])
/* 什麼都沒有 → 空字串；幣別格式不對就不放進去 */
assert.equal(buildShareQuery({}), '')
assert.equal(buildShareQuery({ currency: 'CN' }), '')
assert.equal(buildShareQuery({ currency: 'cny' }), 'currency=CNY')

/* ---------- 匯出圖片的檔名 ---------- */
assert.equal(
  imageExportName({
    index: 1,
    payer: 'Vincent',
    amount: '45',
    currency: 'MOP',
    paidAtText: '2026-09-06 13:47',
    part: 1,
    type: 'image/jpeg',
  }),
  '001-Vincent-45MOP-2026-09-06.jpg',
)
/* 同一筆的第 2 張以後加 -2、-3；沒有型別就用原本檔名的副檔名 */
assert.equal(
  imageExportName({ index: 12, payer: 'Ben', amount: '100', currency: '', paidAtText: '', part: 3, type: '', originalName: 'IMG_2.PNG' }),
  '012-Ben-100-3.png',
)
/* 沒填的部分自動跳過、不合法的字元去掉 */
assert.equal(imageExportName({ index: 7, payer: '', amount: '', currency: '', paidAtText: '', part: 1, type: 'image/png' }), '007.png')
assert.equal(
  imageExportName({ index: 2, payer: 'A/B:C', amount: '5', currency: 'CNY', paidAtText: '2026/1/9', part: 1, type: 'image/jpeg' }),
  '002-ABC-5CNY-2026-01-09.jpg',
)
/* 付款時間的格式：斜線、單數字都收；看不出日期就留空 */
assert.equal(datePart('2026/1/9'), '2026-01-09')
assert.equal(datePart('付款時間：2026.12.31 23:59'), '2026-12-31')
assert.equal(datePart('不知道'), '')
/* 撞名要加 ~2 */
const used = new Set()
assert.equal(uniqueExportName('001-a.jpg', used), '001-a.jpg')
assert.equal(uniqueExportName('001-a.jpg', used), '001-a~2.jpg')
assert.equal(uniqueExportName('001-a.jpg', used), '001-a~3.jpg')

/* ---------- zip：只用儲存不壓縮，但要能被一般解壓縮程式讀出來 ---------- */
assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926, 'CRC-32 的標準測試向量')
{
  const a = new TextEncoder().encode('hello 圖片')
  const b = new Uint8Array([0, 1, 2, 255])
  const blob = zipStore(
    [
      { name: 'a.txt', bytes: a },
      { name: 'b.bin', bytes: b },
    ],
    new Date('2026-09-26T10:00:00'),
  )
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const view = new DataView(bytes.buffer)
  const nA = new TextEncoder().encode('a.txt').length
  const nB = new TextEncoder().encode('b.bin').length
  assert.equal(view.getUint32(0, true), 0x04034b50, '第一個 local file header')
  assert.equal(bytes.length, 30 + nA + a.length + (30 + nB + b.length) + (46 + nA) + (46 + nB) + 22)
  /* 中央目錄與結束記錄的簽章 */
  const centralAt = 30 + nA + a.length + 30 + nB + b.length
  assert.equal(view.getUint32(centralAt, true), 0x02014b50, 'central directory 簽章')
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50, 'end of central directory 簽章')
  assert.equal(view.getUint16(bytes.length - 12, true), 2, '兩筆檔案')
  /* 內容是原封不動搬進去的 */
  assert.deepEqual(bytes.slice(30 + nA, 30 + nA + a.length), a)
}

/* ---------- 缺的欄位 key（把欄位框起來用） ---------- */
{
  /* 預設規則：五個欄位全部勾選、沒有群組 → 每一欄都要填 */
  const empty = { payerId: '', beneficiaryIds: [], amount: '', paidAtText: '', note: '' }
  assert.deepEqual(
    missingFieldKeys(empty),
    ['payer', 'beneficiary', 'amount', 'paidAt', 'note'],
    '全部空的時候五個欄位都要標',
  )
  const allFilled = { payerId: 'p1', beneficiaryIds: ['p2'], amount: '10', paidAtText: '2026-09-28 12:00', note: '午餐' }
  assert.deepEqual(missingFieldKeys(allFilled), [], '都填好了就一個都不標')
  assert.deepEqual(missingFieldKeys({ ...allFilled, note: '' }), ['note'], '只缺備注就只標備注')
  assert.deepEqual(missingFieldKeys({ ...allFilled, paidAtText: '', note: '' }), ['paidAt', 'note'], '缺兩個就標兩個')
  /* 自己加的 N選M 群組：整組沒過就把那一組還沒填的欄位都標起來 */
  assert.deepEqual(missingFieldKeys({ ...allFilled, note: '' }, timeOrNote), [], '二選一填了時間就算過關')
  assert.deepEqual(missingFieldKeys({ ...allFilled, paidAtText: '', note: '午餐' }, timeOrNote), [])
  assert.deepEqual(missingFieldKeys({ ...allFilled, paidAtText: '', note: '' }, timeOrNote), ['paidAt', 'note'])
  /* 關掉某個欄位的勾選就不管它 */
  assert.deepEqual(missingFieldKeys(empty, { checked: ['payer'], groups: [] }), ['payer'], '只勾付錢人時只檢查付錢人')
}

/* ---------- 受益人的純文字（鎖定時顯示用） ---------- */{
  const allPersons = [
    { id: 'p1', name: 'Vincent' },
    { id: 'p2', name: 'Ben' },
    { id: 'p3', name: 'Ken' },
  ]
  assert.equal(
    beneficiaryText({ beneficiaryIds: ['p1', 'p2', 'p3'] }, allPersons),
    'Vincent.Ben.Ken',
    '受益人用「.」接起來',
  )
  assert.equal(beneficiaryText({ beneficiaryIds: ['p2'] }, allPersons), 'Ben')
  assert.equal(beneficiaryText({ beneficiaryIds: [] }, allPersons), '', '沒有受益人是空字串')
  /* 人物不見了就用記錄裡的名字快照 */
  assert.equal(
    beneficiaryText({ beneficiaryIds: ['gone'], beneficiaryNames: { gone: '舊同事' } }, allPersons),
    '舊同事',
  )
  /* 找不到人也沒有快照就跳過，不要留下空的一段 */
  assert.equal(beneficiaryText({ beneficiaryIds: ['p1', 'nope', 'p3'] }, allPersons), 'Vincent.Ken')
}

/* ---------- PWA：離線可用需要的檔案 ---------- */
const root = new URL('..', import.meta.url)
const readRoot = (f) => readFileSync(new URL(f, root), 'utf8')

for (const file of [
  'public/sw.js',
  'public/manifest.json',
  'public/icons/icon-192.png',
  'public/icons/icon-512.png',
  'public/icons/apple-touch-icon.png',
]) {
  assert.ok(existsSync(new URL(file, root)), `離線可用需要 ${file}`)
}

const shell = readRoot('index.html')
assert.match(shell, /rel="manifest"/, 'index.html 要連到 manifest')
assert.match(shell, /apple-touch-icon/, 'index.html 要有 iOS 加到主畫面的圖示')

const manifest = JSON.parse(readRoot('public/manifest.json'))
assert.equal(manifest.display, 'standalone', '加到主畫面要全螢幕')
assert.ok(manifest.icons?.length >= 2, 'manifest 要提供圖示')
assert.equal(manifest.scope, './', '要能在子路徑（GitHub Pages）下開')
/*
 * 刻意不寫 start_url：iOS 加到主畫面時會用它當開啟網址，
 * 一寫死就把分享連結的 ?persons=…&currency=… 丟掉了。
 * 沒有 start_url 時預設就是「當時那一頁的網址」，參數才會留下來。
 */
assert.equal(manifest.start_url, undefined, 'manifest 不要寫 start_url，否則 iOS 會丟掉網址參數')

const sw = readRoot('public/sw.js')
assert.match(sw, /addEventListener\('fetch'/, 'Service Worker 要有 fetch 處理')
assert.match(sw, /traineddata/, 'Service Worker 不該快取語言模型（tesseract 自己存 IndexedDB）')
assert.match(sw, /new Response\(/, '存進快取前要重新包成乾淨的回應，否則 gzip 標頭會讓 script 載入失敗')

/*
 * ---------- QR CODE 傳輸：decimen（AGPL）整合進 src/decimen ----------
 *
 * decimen 用的是「已建置」的檔案，檔名帶雜湊、彼此用相對路徑互找，所以由
 * vite.config.js 的 decimen-runtime 外掛原封不動供應在 /decimen-rt/。
 * 面板（DecimenPanel.vue）則是用 document.getElementById 去綁的那份介面，
 * 少一個 id，runtime 會在模組層直接丟例外、整個 QR 傳輸不能用。
 * 這裡把「runtime 要哪些 id」跟「面板給了哪些 id」對起來，避免以後改壞。
 */
const RUNTIME_FILES = [
  'dialog-BCNB4hJ8.js',
  'send-Bd5Iw8X4.js',
  'receive-CLE1NPaP.js',
  'worker-CAMEZaVI.js',
  'wake-lock-BlIwRfLh.js',
  'share-dialog-B4uABdxi.js',
  'en-AmUQa68W.js',
  'decimen_codec-CbthSiej.wasm',
  'dialog-lwSt6g5n.css',
]
for (const file of RUNTIME_FILES) {
  assert.ok(existsSync(new URL(`src/decimen/runtime/${file}`, root)), `QR 傳輸要用到 src/decimen/runtime/${file}`)
}
for (const file of ['src/decimen/LICENSE', 'src/decimen/NOTICE']) {
  assert.ok(existsSync(new URL(file, root)), `AGPL 的授權與聲明要留著：${file}`)
}
/* 舊的獨立頁面已經整個移除，不該再出現在 public/ */
for (const file of ['public/decimen', 'public/decimen/sender.html', 'public/decimen/receiver.html']) {
  assert.ok(!existsSync(new URL(file, root)), `舊的 QR 靜態頁面應該已經刪掉：${file}`)
}
/* 只留英文語系（面板是英文介面），其他語系檔不一起放 */
const locales = readdirSync(new URL('src/decimen/runtime', root)).filter(
  (f) => !/^(dialog|send|receive|worker|wake-lock|share-dialog|en-|decimen_codec)/.test(f),
)
assert.deepEqual(locales, [], `src/decimen/runtime 不該有預期外的檔案（例如其他語系）：${locales.join(', ')}`)

/* runtime 需要的每一個 id，面板都要有 */
const panel = readRoot('src/components/DecimenPanel.vue')
const runtimeIds = new Set()
for (const file of RUNTIME_FILES.filter((f) => f.endsWith('.js'))) {
  const src = readRoot(`src/decimen/runtime/${file}`)
  for (const m of src.matchAll(/getElementById\("([^"]+)"\)/g)) runtimeIds.add(m[1])
}
assert.ok(runtimeIds.size > 20, `應該抓到一堆 runtime 需要的 id（實際 ${runtimeIds.size} 個）`)
const missing = [...runtimeIds].filter((id) => !panel.includes(`id="${id}"`))
assert.deepEqual(missing, [], `DecimenPanel.vue 少了 runtime 要的 id：${missing.join(', ')}`)

/* 面板不能把 decimen 的標記拆掉（runtime 只在載入時綁一次 DOM） */
assert.match(panel, /id="decimen-app"/, '面板要有被 CSS 限定的根節點 #decimen-app')
assert.ok(
  !/<(main|section|div)[^>]*\bid="decimen-app"[^>]*\bv-(if|show)\b/.test(panel),
  'decimen 的根節點不能用 v-if／v-show，只能用 CSS 切換顯示',
)
assert.match(panel, /virtual:decimen-css/, '面板要載入被限定過的 decimen 樣式')
/* 分享接收端連結是連到 decimen.app 的功能，這裡不做，要把按鈕拿掉 */
assert.match(panel, /button\.text-button/, '要把「分享接收端連結」按鈕拿掉')
/* App 不該再引用舊的靜態頁面或 Cache API 交接 */
const app = readRoot('src/App.vue')
assert.ok(!/public\/decimen/.test(app), 'App.vue 不該再提到 public/decimen')
assert.ok(!/qr-handoff|decimenUrl\(/.test(app), 'App.vue 不該再有舊的 Cache API／開分頁交接')
const main = readRoot('src/main.js')
assert.ok(!/decimen\/(sender|receiver)\.html/.test(main), 'main.js 不該再預熱舊的 QR 靜態頁面')
assert.match(main, /decimen-rt\//, 'main.js 要改成預熱新的 runtime 檔案（離線也能傳）')

/* ---------- decimen 全域 CSS 的限定（縮進 #decimen-app） ---------- */
assert.equal(scopeSelector('*'), '#decimen-app *')
assert.equal(scopeSelector('html'), '#decimen-app')
assert.equal(scopeSelector('body'), '#decimen-app')
assert.equal(scopeSelector(':root'), '#decimen-app')
assert.equal(scopeSelector('button'), '#decimen-app button')
assert.equal(scopeSelector('.send-shell'), '#decimen-app .send-shell')
assert.equal(scopeSelector('.receiver-page .site-header'), '#decimen-app .site-header')
/* 逗號分隔的一串（跟 postcss 一樣會一個一個處理） */
assert.equal(
  scopeCss('.home-page,.tool-page,.receiver-page{flex:1}'),
  '#decimen-app, #decimen-app, #decimen-app{flex:1}',
)
/* 全螢幕狀態掛在真正的 body 上，這一段一定要留著 body 當開頭 */
assert.equal(scopeSelector('body.qr-full'), 'body.qr-full #decimen-app')
assert.equal(scopeSelector('body.qr-full .send-shell'), 'body.qr-full #decimen-app .send-shell')
assert.equal(scopeSelector('body.qr-full #stage[hidden]'), 'body.qr-full #decimen-app #stage[hidden]')
/* @media 要往下遞迴、@keyframes 的影格不能加前綴 */
const scoped = scopeCss(
  '@media (max-width:600px){.a{color:red}}@keyframes spin{0%{opacity:0}100%{opacity:1}}.b{color:blue}',
)
assert.match(scoped, /@media \(max-width:600px\)\{#decimen-app \.a\{color:red\}\}/)
assert.match(scoped, /@keyframes spin\{0%\{opacity:0\}100%\{opacity:1\}\}/)
assert.match(scoped, /#decimen-app \.b\{color:blue\}/)

/*
 * ---------- QR 傳輸收到的東西是不是本程式的備份 ----------
 * 面板可以收到任何檔案（照片、PDF、文字…），匯入前先用這個擋：
 * 不是備份的就交給使用者自己分享／儲存，不要硬丟進匯入流程。
 */
const backupJson = JSON.stringify({ app: 'payment-records', version: 1, persons: [], records: [] })
assert.equal(await isBackupFile(new File([backupJson], 'x.json', { type: 'application/json' })), true, '本程式的備份要認得出來')
assert.equal(await isBackupFile(new File(['hello'], 'a.txt', { type: 'text/plain' })), false, '純文字不是備份')
assert.equal(
  await isBackupFile(new File([JSON.stringify({ app: 'something-else', records: [] })], 'a.json')),
  false,
  '別的 App 的 JSON 不算',
)
assert.equal(
  await isBackupFile(new File([JSON.stringify({ app: 'payment-records' })], 'a.json')),
  false,
  '少了 records 陣列不算',
)
assert.equal(
  await isBackupFile(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])], 'a.png', { type: 'image/png' })),
  false,
  '二進位檔不算（也不該整包讀進來）',
)
assert.equal(await isBackupFile(new File([], 'empty.json')), false, '空檔案不算')
/* 檔名不叫 .json 但內容是備份（對方可能改了檔名）也要認得 */
assert.equal(await isBackupFile(new File([backupJson], 'no-extension')), true)

console.log('test/run.js: 全部通過')
