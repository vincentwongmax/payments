<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import flatpickr from 'flatpickr'
import 'flatpickr/dist/flatpickr.min.css'
import { Mandarin } from 'flatpickr/dist/l10n/zh.js'
import { beneficiaryTotals, formatAmount, pruneSplits, splitTotal } from '../lib/splits.js'
import { fmtDateTime, relativeTime, toAmountText } from '../lib/util.js'

const props = defineProps({
  record: { type: Object, required: true },
  persons: { type: Array, default: () => [] },
  noteCategories: { type: Array, default: () => [] },
  indexLabel: { type: String, default: '' },
  /* 這一筆是不是被點選的那一筆（外框會亮起來） */
  active: { type: Boolean, default: false },
  /* 現在時間（由 App.vue 每半分鐘更新一次，用來算「幾分鐘前」） */
  now: { type: Number, default: 0 },
  /* 這一筆還沒填完（依「匯出前先檢查」的規則）→ 外框變色 */
  needs: { type: Boolean, default: false },
  /* 還沒填的欄位（payer／beneficiary／amount／paidAt／note）→ 那幾個欄位自己框起來 */
  missFields: { type: Array, default: () => [] },
  /* 美麗卡片模式下，按「編輯」單筆切回來的那張卡：多一顆「完成」按鈕回卡片模式 */
  inCardEdit: { type: Boolean, default: false },
})
const emit = defineEmits([
  'view',
  'remove',
  'more',
  'retry',
  'skip',
  'rename-source',
  'pick-note',
  'save-note',
  'attach',
  'select',
  'edit-splits',
  'finish-card-edit',
])

const r = computed(() => props.record)

/* 鎖定：欄位、受益人、重新辨識、補圖全部停用（圖片還是可以放大看） */
const locked = computed(() => !!r.value.locked)

/* 這筆記錄有幾張圖片（主要圖片＋後期補上的），大於 1 時按鈕上會顯示張數 */
const imageTotal = computed(() => (r.value.url ? 1 : 0) + (r.value.extraImages?.length ?? 0))

/*
 * 「這張圖有多個金額，用哪一個？」：鎖定時不顯示；而且只要鎖定過一次，
 * 之後解除也不會再出現（amountChooserOff）。
 */
const showAmountChooser = computed(
  () => (r.value.amounts?.length ?? 0) > 1 && !locked.value && !r.value.amountChooserOff,
)

/* 點卡片任何地方就選取這一筆（點空白處由 App.vue 取消） */
const selectSelf = () => emit('select', props.record)

/*
 * 加入 App 的時間（不是付款時間）：手機版顯示在標題右邊、桌機版顯示在
 * 「圖片」按鈕左邊。點一下會在「多久以前」與完整時間之間切換。
 * 舊資料沒有這個欄位時，退回用圖片的時間。
 */
const stampOpen = ref(false)
const stampMs = computed(() => r.value.createdAt || r.value.fileTime || 0)
const stampFull = computed(() => fmtDateTime(stampMs.value))
const stampText = computed(() =>
  stampOpen.value ? stampFull.value : relativeTime(stampMs.value, props.now || Date.now()),
)

/* 金額只收數字與一個小數點：其他字元一打進來就被去掉 */
function onAmountInput(event) {
  const clean = toAmountText(event.target.value)
  if (event.target.value !== clean) event.target.value = clean
  r.value.amount = clean
}

/* 清空金額（欄位右邊的小 ×）；清完把游標留在欄位裡，方便直接重打 */
const amountInputEl = ref(null)
function clearAmount() {
  if (locked.value) return
  r.value.amount = ''
  amountInputEl.value?.focus()
}

/* 手動新增的記錄補圖片用（可以一次選多張） */
const pickEl = ref(null)
function onPickFile(event) {
  const files = [...(event.target.files ?? [])]
  event.target.value = ''
  if (files.length) emit('attach', props.record, files)
}

/*
 * 付款時間：**一個輸入框，兩段式選擇**
 *   1. 點欄位 → 跳 flatpickr 日曆選「日期」
 *   2. 選完日期 → 同一個位置換成瀏覽器原生的「時間」選擇器
 *      （iPhone 上是內建的時／分滾輪，不用按小箭頭，比較好操作）
 * 兩段都選完就合併成 "YYYY-MM-DD HH:mm"，也可以直接打字。
 */
const dateInputEl = ref(null) // 可見的文字欄位（平常顯示完整日期時間）
const timeStepEl = ref(null) // 第二段：原生時間選擇器
const dateAnchorEl = ref(null) // flatpickr 的掛載點（不可見）
const step = ref('idle') // idle | time
let datePicker = null

const pad2 = (n) => String(n).padStart(2, '0')
const todayString = () => {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

const dateValue = computed(() => String(r.value.paidAtText ?? '').slice(0, 10))
const clockValue = computed(() => {
  const t = String(r.value.paidAtText ?? '').slice(11, 16)
  return /^\d{2}:\d{2}$/.test(t) ? t : ''
})
const paidAtDisplay = computed(() =>
  dateValue.value ? `${dateValue.value}${clockValue.value ? ` ${clockValue.value}` : ''}` : '',
)

function writePaidAt(date, time) {
  r.value.paidAtText = `${date || todayString()} ${time || '00:00'}`
  r.value.paidAtManual = true
}

/* 平常可以直接打字（打 "2026-09-15 18:30" 這種格式） */
function onTypePaidAt(event) {
  r.value.paidAtText = event.target.value
  r.value.paidAtManual = true
}

/* 第一段：按右邊的日曆圖示才會打開（點輸入框只聚焦，方便直接打字） */
function openDateStep() {
  if (locked.value || step.value !== 'idle') return
  datePicker?.open()
}

/* 第二段：日期選好後，換成原生時間選擇器並自動聚焦（使用者剛點過，iOS 會跳滾輪） */
function startTimeStep(date) {
  datePicker?.close()
  writePaidAt(date, clockValue.value || '12:00')
  step.value = 'time'
  nextTick(() => {
    timeStepEl.value?.focus()
    timeStepEl.value?.click?.()
  })
}

/* 調整時間時先記下來就好，要按「完成」（或在手機上收起滾輪）才回到原本的欄位 */
function onTimeChanged(event) {
  writePaidAt(dateValue.value, event.target.value)
}

const finishTimeStep = () => {
  /* 保險：有些瀏覽器 blur 早於 change，這裡再讀一次值寫回去 */
  const value = timeStepEl.value?.value
  if (value) writePaidAt(dateValue.value, value)
  step.value = 'idle'
}

/*
 * 「現在」按鈕：直接把付款時間填成現在（例：現在 2026-09-28 12:46 → 2026-09-28 12:46）。
 * 填完也標成「使用者自己填的」，之後重新辨識不會被蓋掉。
 */
function fillNow() {
  if (locked.value) return
  r.value.paidAtText = fmtDateTime(Date.now())
  r.value.paidAtManual = true
  step.value = 'idle'
}

/*
 * 日曆裡多一個「現在」：選日期的那個面板最下面一排，按了就填成現在的時間。
 * （使用者要的：固定在日曆裡，不用另外開設定、也不用多一顆按鈕在外面。）
 */
function addNowButton(instance) {
  const cal = instance?.calendarContainer
  if (!cal || cal.querySelector('.now-in-cal')) return
  const row = document.createElement('div')
  row.className = 'now-in-cal'
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = '現在'
  btn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    instance.close()
    fillNow()
  })
  row.append(btn)
  cal.append(row)
}

onMounted(() => {
  if (!dateAnchorEl.value) return
  /* 只把合法的日期交給 flatpickr（壞值會讓它丟錯，整張卡片就壞了） */
  const initial = /^\d{4}-\d{2}-\d{2}$/.test(dateValue.value) ? dateValue.value : undefined
  try {
    datePicker = flatpickr(dateAnchorEl.value, {
      dateFormat: 'Y-m-d',
      allowInput: true,
      locale: Mandarin,
      disableMobile: true, // 一律用 flatpickr 的日曆（手機上也一樣）
      showArrow: false, // 置中顯示，箭頭會對不上位置
      /* 置中由 style.css 的全域規則負責（一開始就固定在正中間，
         不會先出現在輸入框下方再跳回中間），這裡也不需要開場動畫 */
      animate: false,
      defaultDate: initial,
      onOpen: (_dates, _text, instance) => addNowButton(instance),
      onChange: (_dates, text) => {
        if (text) startTimeStep(text)
      },
    })
  } catch (e) {
    /* 日曆壞掉不該讓整張卡片（甚至整個清單）停止更新 */
    datePicker = null
    console.warn('flatpickr 初始化失敗：', e)
  }
})

onBeforeUnmount(() => {
  datePicker?.destroy()
  datePicker = null
})

/* 辨識完成後程式會自己填時間，這裡要把日曆同步過去 */
watch(dateValue, (next) => {
  if (!datePicker) return
  if (next === datePicker.input.value) return
  datePicker.setDate(next || null, false)
})

const amountText = (a) => `${a.currency || '未標示'} ${a.value}`

function statusText(rec) {
  if (rec.ocrStatus === 'running') return rec.ocrProgress ? `辨識中 ${rec.ocrProgress}%` : '辨識中'
  if (rec.ocrStatus === 'error') return '辨識失敗'
  if (rec.ocrStatus === 'none') return '手動新增'
  if (rec.ocrStatus === 'skipped') return '已跳過辨識'
  if (rec.ocrStatus !== 'done') return '等待辨識'

  const hasAmount = (rec.amounts?.length ?? 0) > 0
  const hasTime = !!rec.paidAtText
  if (hasAmount && hasTime) return '已辨識'
  if (hasAmount) return '只讀到金額'
  if (hasTime) return '只讀到時間'
  return '沒抓到，請手動填'
}

const statusKind = (rec) => {
  if (rec.ocrStatus === 'error') return 'error'
  if (rec.ocrStatus === 'none' || rec.ocrStatus === 'skipped') return 'idle'
  if (rec.ocrStatus !== 'done') return 'idle'
  return (rec.amounts?.length ?? 0) > 0 && rec.paidAtText ? 'done' : 'warn'
}

/* 失敗或已跳過的，可以點標籤重新辨識（鎖定的不行） */
const canRetry = (rec) => !rec.locked && (rec.ocrStatus === 'error' || rec.ocrStatus === 'skipped')

/* 已選的受益人（名字＋id；鎖定時用 chips 的樣子顯示這幾個，但按不動） */
const selectedBeneficiaries = computed(() =>
  (r.value.beneficiaryIds ?? [])
    .map((id) => ({
      id,
      name: props.persons.find((p) => p.id === id)?.name ?? r.value.beneficiaryNames?.[id] ?? '',
    }))
    .filter((b) => b.name),
)

/* 金額分配：每位受益人的小計（主頁名字下方的小標籤會顯示這個金額） */
const hasSplits = computed(() => (r.value.splits?.length ?? 0) > 0)
const splitTotals = computed(() => beneficiaryTotals(r.value.splits))
const amountFor = (personId) => splitTotals.value[personId] ?? 0
/* 有分配、但總和跟「付款多少錢」對不上 → 「更多」按鈕變橘色提醒 */
const splitMismatch = computed(() => {
  if (!hasSplits.value) return false
  const total = splitTotal(r.value.splits)
  const target = Number(String(r.value.amount ?? '').trim())
  const targetValue = Number.isFinite(target) && target > 0 ? target : 0
  return Math.abs(total - targetValue) >= 0.005
})
/* 分配頁面關掉時留下未完成草稿 → 「付款多少錢」輸入框顯示「未完成」標籤 */
const hasUnfinishedSplit = computed(() => (r.value.splitDraft?.length ?? 0) > 0)

/* 主頁受益人變動時，未完成草稿裡也把已不是受益人的人拿掉（列留著，使用者可以再選） */
function pruneDraftBeneficiaries(allowed) {
  if (!r.value.splitDraft?.length) return
  const set = new Set(allowed)
  r.value.splitDraft = r.value.splitDraft.map((row) => ({
    ...row,
    beneficiaryIds: (row.beneficiaryIds ?? []).filter((id) => set.has(id)),
  }))
}

/* 這一筆有哪幾個欄位還沒填（用來把那幾個欄位框起來） */
const miss = (key) => props.missFields.includes(key)

/* 人物清單裡找不到的付錢人／受益人（自動補不回來的那種） */
const payerGone = computed(
  () => !!r.value.payerId && !props.persons.some((p) => p.id === r.value.payerId),
)
const goneBeneficiaries = computed(() =>
  (r.value.beneficiaryIds ?? []).filter((id) => !props.persons.some((p) => p.id === id)).length,
)

const allSelected = computed(
  () =>
    props.persons.length > 0 &&
    props.persons.every((p) => r.value.beneficiaryIds.includes(p.id)),
)

function toggleAllBeneficiaries() {
  const selectingAll = !allSelected.value
  r.value.beneficiaryIds = selectingAll ? props.persons.map((p) => p.id) : []
  /* 使用者按「全選」時，接著開分配頁不要自動平均預填，保持空白讓他自己新增 */
  r.value.allBeneficiariesSelected = selectingAll
  if (r.value.splits?.length) r.value.splits = pruneSplits(r.value.splits, r.value.beneficiaryIds)
  pruneDraftBeneficiaries(r.value.beneficiaryIds)
}

function chooseAmount(a) {
  r.value.currency = a.currency
  r.value.amount = String(a.value)
  r.value.currencyLocked = true
}

/*
 * 關掉「這張圖有多個金額，用哪一個？」：跟鎖定過一次一樣，這筆之後不會再問
 * （amountChooserOff 會跟著記錄存到本機）。金額就維持目前欄位裡的值。
 */
function dismissAmountChooser() {
  r.value.amountChooserOff = true
}

function toggleBeneficiary(id) {
  const list = r.value.beneficiaryIds
  r.value.allBeneficiariesSelected = false
  const at = list.indexOf(id)
  if (at < 0) list.push(id)
  else {
    list.splice(at, 1)
    /* 拿掉受益人時，他的金額分配列也一起拿掉（整列沒人就整列刪除） */
    if (r.value.splits?.length) r.value.splits = pruneSplits(r.value.splits, list)
    pruneDraftBeneficiaries(list)
  }
}
</script>

<template>
  <article class="rec" :class="{ on: active, locked, needs: needs && !locked }" @click="selectSelf">
    <div class="thumbs">
      <button
        v-if="r.url"
        type="button"
        class="thumb thumb-third thumb-btn"
        title="點圖放大（上方 1/3）"
        :aria-label="`放大檢視 ${r.fileName}（上方 1/3）`"
        :style="{ backgroundImage: `url(${r.url})` }"
        @click="emit('view', r)"
      />
      <button v-if="r.url" type="button" class="thumb-btn" title="點圖放大" @click="emit('view', r)">
        <img class="thumb" :src="r.url" :alt="r.fileName" />
      </button>
      <!-- 沒有圖片時，點這格就能補圖上去（可以一次選多張，鎖定的不行） -->
      <button
        v-else
        type="button"
        class="thumb thumb-empty"
        :disabled="locked"
        :title="locked ? '已鎖定，要補圖片請先解除' : '點一下上傳這筆的圖片（可以一次選多張）'"
        @click="pickEl.click()"
      >
        無圖
      </button>
      <input
        ref="pickEl"
        class="sr-only"
        type="file"
        accept="image/*"
        multiple
        @change="onPickFile"
      />
    </div>

    <div class="body">
      <div class="top">
        <span class="file" :title="r.fileName">{{ r.fileName }}</span>
        <button
          type="button"
          class="badge"
          :class="[`badge-${statusKind(r)}`, { 'badge-tap': canRetry(r) }]"
          :disabled="!canRetry(r)"
          :title="canRetry(r) ? '點一下重新辨識' : ''"
          @click="canRetry(r) && emit('retry', r)"
        >
          {{ statusText(r) }}
        </button>
        <!-- 鎖定標記：進「更多」才能解除 -->
        <span v-if="locked" class="lock-tag" title="這筆記錄已鎖定，按「更多」可以解除">
          <svg
            viewBox="0 0 24 24"
            width="11"
            height="11"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <rect x="5" y="11" width="14" height="9" rx="2" />
            <path d="M8 11V8a4 4 0 0 1 8 0v3" />
          </svg>
          已鎖定
        </span>
        <!-- 加入 App 的時間：手機版在標題右邊、桌機版在「圖片」左邊 -->
        <span class="spacer" />
        <button
          v-if="stampMs"
          type="button"
          class="stamp"
          :class="{ 'stamp-open': stampOpen }"
          :title="stampOpen ? '點一下收起' : `加入時間：${stampFull}`"
          @click="stampOpen = !stampOpen"
        >
          {{ stampText }}
        </button>
        <!-- 手機版：按鈕一律換到下一行（標題那一行只放標題、標籤與時間） -->
        <span class="top-break" />
        <!-- 辨識中／等待辨識：可以只跳過這一張（要重新辨識就點上面的標籤） -->
        <button
          v-if="r.ocrStatus === 'running' || r.ocrStatus === 'pending'"
          class="btn btn-icon"
          :disabled="locked"
          title="這張不要辨識（圖與其他欄位都留著）"
          @click="emit('skip', r)"
        >
          跳過
        </button>
        <button
          v-if="r.url"
          class="btn btn-icon"
          :title="imageTotal > 1 ? `這筆有 ${imageTotal} 張圖片` : '看圖片'"
          @click="emit('view', r)"
        >
          圖片
          <!-- 多張圖片：加一個「多張」圖示（滑過去看得到有幾張） -->
          <svg
            v-if="imageTotal > 1"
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
        <!-- 刪除搬到「更多」裡面（鎖定／解除也在那裡） -->
        <button
          class="btn btn-icon"
          :class="{ 'btn-more-locked': locked }"
          :title="locked ? '已鎖定：可以解除或刪除這筆記錄' : '鎖定、解除或刪除這筆記錄'"
          @click="emit('more', r)"
        >
          更多
        </button>
        <button
          type="button"
          class="seq"
          :title="`來源：${r.source || '本機'}｜點一下可重新命名`"
          @click="emit('rename-source', r)"
        >
          {{ indexLabel }}
        </button>
        <button
          v-if="inCardEdit"
          type="button"
          class="btn btn-icon card-edit-done"
          title="完成編輯，回到美麗卡片模式"
          @click.stop="emit('finish-card-edit', r)"
        >
          完成
        </button>
      </div>

      <div class="grid">
        <label class="field" :class="{ 'needs-field': miss('payer') }">
          <span class="lbl">付錢人</span>
          <select v-model="r.payerId" class="input" :disabled="locked || !persons.length">
            <option value="">{{ persons.length ? '請選擇' : '請先新增人物' }}</option>
            <!-- 記錄指到的人物已經不在清單裡（補不回來時）：至少要看得出這一筆有問題 -->
            <option v-if="payerGone" :value="r.payerId">⚠ 找不到這位人物，請重新選擇</option>
            <option v-for="p in persons" :key="p.id" :value="p.id">
              {{ p.name }}{{ p.isSelf ? '（自己）' : '' }}
            </option>
          </select>
        </label>

        <label class="field" :class="{ 'needs-field': miss('paidAt') }">
          <span class="lbl">付款時間</span>
          <span class="time-slot">
            <input
              v-if="step === 'idle'"
              ref="dateInputEl"
              class="input time-input"
              placeholder="YYYY-MM-DD HH:mm"
              :value="paidAtDisplay"
              :disabled="locked"
              @input="onTypePaidAt"
            />
            <!-- 第二段：同一個位置換成原生時間選擇器（iPhone 是滾輪） -->
            <input
              v-else
              ref="timeStepEl"
              class="input time-input time-input-ok"
              type="time"
              aria-label="選時間"
              :value="clockValue || '12:00'"
              @change="onTimeChanged"
              @input="onTimeChanged"
              @blur="finishTimeStep"
            />
            <!-- 調整完時間要按「完成」才收起（手機上收起滾輪也等於完成） -->
            <button
              v-if="step === 'time'"
              type="button"
              class="time-ok-btn"
              @click="finishTimeStep"
            >
              完成
            </button>
            <!-- 只有按這個日曆按鈕才會打開選擇器（鎖定時不給按） -->
            <button
              v-if="step === 'idle'"
              type="button"
              class="time-pick-btn"
              :disabled="locked"
              title="選日期與時間"
              aria-label="選日期與時間"
              @click="openDateStep"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
            </button>
            <!-- flatpickr 的掛載點（看不見，只負責跳日曆） -->
            <input ref="dateAnchorEl" class="sr-only" type="text" tabindex="-1" aria-hidden="true" />
          </span>
        </label>

        <label class="field" :class="{ 'needs-field': miss('amount') }">
          <span class="lbl">付款多少錢{{ r.currency ? `（${r.currency}）` : '' }}</span>
          <span class="amount-slot" :class="{ 'has-unfinished': hasUnfinishedSplit }">
            <input
              ref="amountInputEl"
              :value="r.amount"
              class="input amount"
              inputmode="decimal"
              placeholder="0.00"
              :disabled="locked"
              @input="onAmountInput"
            />
            <!-- 分配頁面關掉時還有沒填完的草稿：輸入框裡多一個「未完成」標籤 -->
            <span v-if="hasUnfinishedSplit" class="amount-unfinished" title="分配金額還沒填完，點受益人右邊的「更多」繼續">
              未完成
            </span>
            <!-- 清空金額：固定出現的小圖示，按了把金額清成空白（鎖定時不給按） -->
            <button
              type="button"
              class="amount-clear-btn"
              :disabled="locked || !String(r.amount ?? '').length"
              title="清空金額"
              aria-label="清空金額"
              @click="clearAmount"
            >
              <svg
                viewBox="0 0 24 24"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                stroke-width="2.4"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </span>
        </label>

        <div class="field note-field" :class="{ 'needs-field': miss('note') }">
          <span class="lbl">備注</span>
          <span class="note-slot">
            <input
              v-model="r.note"
              class="input note-input"
              placeholder="例如：公司聚餐"
              :disabled="locked"
            />
            <!-- 只有按這個圖示才會打開常用分類清單（跟付款時間的日曆按鈕同一個做法） -->
            <button
              type="button"
              class="note-pick-btn"
              :disabled="locked"
              title="從常用分類挑一個"
              aria-label="從常用分類挑一個"
              @click="emit('pick-note', r)"
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M4 7h16" />
                <path d="M4 12h10" />
                <path d="M4 17h7" />
                <path d="M17.5 15.5l3 3-3 3" />
              </svg>
            </button>
          </span>
        </div>
      </div>

      <div class="field" :class="{ 'needs-field': miss('beneficiary') }">
        <span class="lbl">受益人（可多選）</span>
        <!-- 鎖定之後不能再改：保留原本 chips 的樣子，但只顯示已經選的那幾位、按不動 -->
        <div v-if="locked" class="chips">
          <span v-if="!selectedBeneficiaries.length" class="chip is-static is-empty">沒有選受益人</span>
          <span
            v-for="b in selectedBeneficiaries"
            :key="b.id"
            class="chip on is-static"
            :class="{ 'has-amount': hasSplits }"
          >
            <span class="chip-name">{{ b.name }}</span>
            <span v-if="hasSplits" class="chip-amount">
              <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" />
                <circle cx="7.5" cy="7.5" r="1.2" />
              </svg>
              {{ formatAmount(amountFor(b.id)) }}
            </span>
          </span>
        </div>
        <div v-else-if="persons.length" class="chips">
          <button
            type="button"
            class="chip chip-all"
            :class="{ on: allSelected }"
            @click="toggleAllBeneficiaries"
          >
            {{ allSelected ? '取消全選' : '全選' }}
          </button>
          <button
            v-for="p in persons"
            :key="p.id"
            type="button"
            class="chip"
            :class="{
              on: r.beneficiaryIds.includes(p.id),
              'has-amount': r.beneficiaryIds.includes(p.id) && hasSplits,
            }"
            @click="toggleBeneficiary(p.id)"
          >
            <span class="chip-name">{{ p.name }}</span>
            <span v-if="r.beneficiaryIds.includes(p.id) && hasSplits" class="chip-amount">
              <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" />
                <circle cx="7.5" cy="7.5" r="1.2" />
              </svg>
              {{ formatAmount(amountFor(p.id)) }}
            </span>
          </button>
          <!-- 受益人的最後（最後一位的右手邊）：＋ 圖示 → 打開金額分配頁面；不論是否全選都顯示 -->
          <button
            type="button"
            class="chip chip-more"
            :class="{ 'has-mismatch': splitMismatch }"
            :title="splitMismatch ? '分配金額和付款金額對不上，點這裡調整' : '新增／調整分配金額'"
            aria-label="分配金額"
            @click.stop="emit('edit-splits', r)"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
        <p v-else class="hint">還沒有可選的人物。</p>
        <p v-if="goneBeneficiaries" class="hint">
          有 {{ goneBeneficiaries }} 位受益人已經不在人物清單裡，請重新選擇。
        </p>
      </div>

      <div v-if="showAmountChooser" class="field">
        <span class="lbl">這張圖有多個金額，用哪一個？</span>
        <div class="chips">
          <!-- 關閉：最左邊的小圖示，按了就不再問這筆（金額維持現在的值） -->
          <button
            type="button"
            class="chip-x"
            title="關閉這個選擇（這筆之後不會再問）"
            aria-label="關閉金額選擇"
            @click="dismissAmountChooser"
          >
            <svg
              viewBox="0 0 24 24"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              stroke-width="2.6"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <button
            v-for="a in r.amounts"
            :key="`${a.currency}:${a.value}`"
            type="button"
            class="chip"
            :class="{ on: r.currency === a.currency && Number(r.amount) === a.value }"
            @click="chooseAmount(a)"
          >
            {{ amountText(a) }}
          </button>
        </div>
      </div>

      <p v-if="r.ocrError" class="err">{{ r.ocrError }}</p>
    </div>
  </article>
</template>

<style scoped>
.rec {
  display: grid;
  grid-template-columns: 104px 1fr;
  gap: 14px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  box-shadow: var(--shadow-sm);
  transition: border-color 0.16s, box-shadow 0.16s;
}

.seq {
  flex: none;
  padding: 3px 9px;
  border: 1px dashed var(--line-strong);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
}

.seq:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.rec:hover {
  border-color: var(--line-strong);
  box-shadow: var(--shadow);
}

/*
 * 被點到的記錄：外框亮起來（兩層：實線 ＋ 淡淡的光暈），
 * 點畫面空白處或別筆記錄才會換人。放在 :hover 後面才蓋得過 hover。
 * 顏色可以用「設定 → 顏色 → 選取顏色」自己換（--pick，預設＝原本的綠色）。
 */
.rec.on {
  border-color: var(--pick);
  box-shadow: 0 0 0 3px var(--pick-soft), var(--shadow);
}

/*
 * 還沒填完（依「匯出前先檢查」的規則）：外框變黃。
 * 放在 .rec.on 後面、.rec.locked 前面——鎖定的人本來就不用再填，所以鎖定色優先。
 * 顏色可以在「設定 → 顏色 → 還沒填完的外框顏色」改（--need）。
 */
.rec.needs {
  border-color: var(--need);
}

.rec.needs:hover {
  border-color: var(--need-dark);
}

.rec.needs.on {
  border-color: var(--need);
  box-shadow: 0 0 0 3px var(--need-soft), var(--shadow);
}

/*
 * 還沒填完（依「匯出前先檢查」的規則）：這一筆缺哪一個欄位，就只框那幾個欄位。
 * 顏色可以在「設定 → 顏色 → 還沒填完」改（--need）。
 */
.needs-field .input,
.needs-field .chips {
  border-color: var(--need);
  background: var(--need-soft);
}

/* chips 是一整排，用 inset 的框線畫在每一顆上面（跟卡片外框同一個顏色） */
.needs-field .chips {
  padding: 4px;
  border: 2px solid var(--need);
  border-radius: var(--radius-sm);
}

.needs-field .lbl {
  color: var(--need-dark);
  font-weight: 650;
}

/*
 * 已鎖定：外框改成玫瑰色（跟「已鎖定」標記同一個顏色），
 * 放在 .rec.on 後面，所以鎖定時玫瑰色優先。
 */
.rec.locked {
  border-color: var(--lock);
}

.rec.locked:hover {
  border-color: var(--lock);
}

.rec.locked.on {
  border-color: var(--lock);
  box-shadow: 0 0 0 3px var(--lock-soft), var(--shadow);
}

/*
 * 鎖定：整張卡片的文字都變灰（檔名、欄位標籤、欄位內容、受益人、加入時間…），
 * 只留「已辨識」那顆狀態標籤與「已鎖定」標記有顏色。
 * 「圖片」「更多」是還按得動的按鈕，所以不變灰。
 */
.rec.locked .file,
.rec.locked .lbl,
.rec.locked .hint,
.rec.locked .input,
.rec.locked .chip,
.rec.locked .thumb-empty,
.rec.locked .stamp {
  color: var(--muted);
}

.rec.locked .lbl,
.rec.locked .stamp {
  opacity: 0.85;
}

/* 選到的受益人原本是綠色，鎖定時一起灰掉 */
.rec.locked .chip.on,
.rec.locked .chip-all {
  border-color: var(--line-strong);
  background: var(--surface-2);
  color: var(--muted);
}

.rec.locked .chip-amount {
  background: rgba(24, 38, 26, 0.07);
  color: var(--muted);
}

/* 鎖定時欄位是灰的、不能打字，但要看得出內容 */
.rec.locked .input:disabled,
.rec.locked .time-pick-btn:disabled,
.rec.locked .note-pick-btn:disabled,
.rec.locked .amount-clear-btn:disabled {
  color: var(--muted);
  background: var(--surface);
  opacity: 0.75;
}

.rec.locked .time-pick-btn:disabled,
.rec.locked .note-pick-btn:disabled,
.rec.locked .amount-clear-btn:disabled {
  background: transparent;
}

.rec.locked .chip:disabled {
  opacity: 0.6;
  cursor: default;
}

.rec.locked .chip.on:disabled {
  opacity: 1;
}

.lock-tag {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--lock);
  border-radius: 999px;
  background: var(--lock-soft);
  color: var(--lock-dark);
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
}

/* 已鎖定的「更多」按鈕給一點提示色，不然看不出這張卡片不能改 */
.btn-more-locked {
  border-color: var(--lock);
  color: var(--lock-dark);
}

.thumb-btn {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  cursor: zoom-in;
}

.thumbs {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 只顯示圖片上方 1/3 的縮圖，手機才有（.thumb.thumb-third 是為了蓋過上面的 .thumb） */
.thumb.thumb-third {
  display: none;
}

.thumb {
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: #eceee9;
  object-fit: cover;
}

.thumb-empty {
  display: grid;
  place-items: center;
  padding: 0;
  border-style: dashed;
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}

.thumb-empty:hover {
  border-color: var(--accent);
  color: var(--accent);
}

/* 鎖定時不能補圖：滑過去看得到原因（title），游標也不要騙人 */
.thumb-empty:disabled {
  cursor: default;
  opacity: 0.65;
}

.field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
}

.amount {
  font-size: 17px;
  font-weight: 600;
}

.body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.file {
  min-width: 0;
  overflow: hidden;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.spacer {
  flex: 1;
}

/* 美麗卡片模式單筆編輯的「完成」按鈕：回到美麗卡片外觀 */
.card-edit-done {
  flex: none;
  border-color: rgba(31, 74, 54, 0.34);
  background: #eaf5ee;
  color: #1d5338;
  font-weight: 700;
}

.card-edit-done:hover {
  border-color: #2f6f4e;
  background: #d9ecdff;
}

/* 手機版才會出現的換行點（桌機版不佔位） */
.top-break {
  display: none;
}

/* 加入 App 的時間：小小的、低調的一行字，點一下切換成完整時間 */
.stamp {
  flex: none;
  padding: 2px 0;
  border: 0;
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
}

.stamp:hover {
  color: var(--accent);
}

/* 展開成完整時間時給個底線，看得出是按過的狀態 */
.stamp-open {
  color: var(--accent);
  text-decoration: underline dotted;
}

.badge {
  flex: none;
  padding: 2px 8px;
  border: 0;
  border-radius: 999px;
  background: #eef0ec;
  color: var(--muted);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  /* 標籤本身是 button（可點的那兩種狀態），這裡把按鈕預設外觀清掉 */
  cursor: default;
  appearance: none;
}

/* 失敗／已跳過：點標籤就重新辨識 */
.badge-tap {
  cursor: pointer;
}

.badge-tap:hover {
  filter: brightness(0.96);
  text-decoration: underline dotted;
}

.badge-done {
  background: var(--accent-soft);
  color: var(--accent);
}

.badge-warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.badge-error {
  background: var(--danger-soft);
  color: var(--danger);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.lbl {
  color: var(--muted);
  font-size: 12px;
  font-weight: 550;
}

/* 付款多少錢：輸入框（右邊內嵌一個清空金額的小 ×），寬度跟其他欄位一樣 */
.amount-slot {
  position: relative;
  display: block;
  width: 100%;
}

.amount-slot .amount {
  width: 100%;
  padding-right: 40px;
}

.amount-slot.has-unfinished .amount {
  padding-right: 82px;
}

/* 分配還沒填完時，付款金額輸入框裡的小標籤（在清空按鈕左邊） */
.amount-unfinished {
  position: absolute;
  top: 50%;
  right: 38px;
  transform: translateY(-50%);
  padding: 1px 6px;
  border: 1px solid #e8c98f;
  border-radius: 999px;
  background: var(--warn-soft);
  color: var(--warn);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.45;
  white-space: nowrap;
  pointer-events: none;
}

.amount-clear-btn {
  position: absolute;
  top: 50%;
  right: 5px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.amount-clear-btn:hover:not(:disabled) {
  background: var(--danger-soft);
  color: var(--danger);
}

/* 沒有金額可清（或鎖定）時還是看得到，只是變淡、按不動 */
.amount-clear-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

/* 備注：輸入框（右邊內嵌一個打開常用分類的圖示按鈕），寬度跟其他欄位一樣 */
.note-slot {
  position: relative;
  display: block;
  width: 100%;
}

.note-input {
  width: 100%;
  padding-right: 40px;
}

.note-pick-btn {
  position: absolute;
  top: 50%;
  right: 5px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.note-pick-btn:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

/* 付款時間：一個欄位（兩段式選擇，日期→時間）＋右邊的日曆按鈕 */
.time-slot {
  position: relative;
  display: block;
  width: 100%;
}

.time-input {
  width: 100%;
  padding-right: 40px;
  cursor: text;
}

.time-pick-btn {
  position: absolute;
  top: 50%;
  right: 5px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

/* 第二段的「完成」按鈕：按了才回到原本的欄位 */
.time-input-ok {
  padding-right: 66px;
}

.time-ok-btn {
  position: absolute;
  top: 50%;
  right: 5px;
  transform: translateY(-50%);
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: 7px;
  background: var(--surface);
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.time-ok-btn:hover {
  background: var(--accent-soft);
}

.time-pick-btn:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

/*
 * 日曆裡的「現在」：加在日曆面板最下面一排（見 addNowButton）。
 * 這一段沒有 scoped 屬性（動態建立的節點拿不到），所以用 !important 蓋掉 flatpickr 的樣式。
 */
:global(.flatpickr-calendar .now-in-cal) {
  padding: 6px 8px 8px;
  border-top: 1px solid #e6e6e6;
}

:global(.flatpickr-calendar .now-in-cal button) {
  width: 100%;
  height: 30px;
  border: 1px solid #d2d5cb;
  border-radius: 7px;
  background: #fff;
  color: #2f6f4e;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
}

:global(.flatpickr-calendar .now-in-cal button:hover) {
  background: #e9f0ea;
}

/* 日曆置中顯示時，背景加一層薄薄的遮罩讓它更好點 */
.flatpickr-calendar {
  z-index: 60;
  box-shadow: 0 12px 40px -8px rgba(26, 30, 24, 0.3);
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/*
 * 鎖定時受益人的樣子：維持原本 chips 的圓角樣式，但只顯示「已選的那幾位」、而且不能按。
 */
.chip.is-static {
  display: inline-flex;
  align-items: center;
  cursor: default;
  font-weight: 600;
}

.chip.is-static.is-empty {
  border-style: dashed;
  background: var(--surface);
  color: var(--muted);
  font-weight: 500;
}

.chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 11px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--surface);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
}

/* 有分配金額的受益人：名字在上、金額小標籤在下（同一個 chip 裡） */
.chip.has-amount {
  flex-direction: column;
  gap: 2px;
  min-height: 46px;
  padding: 4px 11px 5px;
  border-radius: 13px;
  line-height: 1.15;
}

.chip-name {
  display: block;
}

.chip-amount {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  background: #fdecec;
  color: #c62828;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
}

.chip-amount svg {
  flex: none;
}

/* 受益人的「＋」：打開金額分配頁面；分配總和對不上時變橘色提醒 */
.chip-more {
  flex: none;
  min-width: 34px;
  padding: 5px 8px;
  justify-content: center;
  border-style: dashed;
  border-color: var(--accent);
  background: var(--surface);
  color: var(--accent);
  font-weight: 650;
}

.chip-more svg {
  flex: none;
  display: block;
}

.chip-more:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.chip-more.has-mismatch {
  border-style: solid;
  border-color: var(--warn);
  background: var(--warn-soft);
  color: var(--warn);
}

/* 「多個金額」那一排最左邊的關閉鈕：不用搶眼的小圓形圖示 */
.chip-x {
  flex: none;
  align-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: 50%;
  background: var(--surface);
  color: var(--muted);
  cursor: pointer;
  transition: border-color 0.14s, color 0.14s;
}

.chip-x:hover {
  border-color: var(--danger);
  color: var(--danger);
}

.chip.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

/* 「全選」是動作不是人名，用霧玫瑰色跟人物選項區分 */
.chip-all {
  border-style: dashed;
  border-color: var(--rose-line);
  background: var(--surface);
  color: var(--rose);
  font-weight: 650;
}

.chip-all:hover {
  border-color: var(--rose);
  background: var(--rose-soft);
}

.chip-all.on {
  border-style: solid;
  border-color: var(--rose);
  background: var(--rose-soft);
  color: var(--rose);
}

@media (max-width: 560px) {
  .rec {
    grid-template-columns: 68px 1fr;
    gap: 10px;
    /* 縮圖垂直置中 */
    align-items: center;
  }

  /*
   * 手機上卡片內文只有 200 多 px，備注的圖示按鈕內嵌在輸入框裡，
   * 不會再擠壓輸入框的寬度。
   */
  .note-input {
    font-size: 16px;
  }

  /* iOS 對字級小於 16px 的輸入框會在對焦時把整頁放大 */
  .time-input {
    font-size: 16px;
  }

  /* 手機截圖是 9:19 左右的長條，用 contain 才不會被裁掉一大塊 */
  .thumb {
    aspect-ratio: 9 / 19;
    object-fit: contain;
  }

  /* 上方 1/3 的縮圖：跟完整縮圖一樣大，內容只取圖片上方 1/3（等於放大 3 倍） */
  .thumb.thumb-third {
    display: block;
    aspect-ratio: 9 / 19;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background-color: #eceee9;
    background-repeat: no-repeat;
    background-position: top center;
    background-size: auto 300%;
  }

  .seq {
    font-size: 10px;
  }

  .top {
    flex-wrap: wrap;
  }

  /*
   * 標題那一行：標題、標籤、加入時間；按鈕一律換到下一行。
   * 標題用 flex-basis 0：長檔名才不會把「標籤」與「加入時間」擠到下一行
   * （換行是用每個項目的內容寬度判斷的，不先給 0 的話長檔名一定換行）。
   * 手機版不需要中間那段彈性空白，標題自己會把後面兩個推到右邊。
   */
  .file {
    flex: 1 1 0;
  }

  .top .spacer {
    display: none;
  }

  /* 手指比較大：時間的文字點擊範圍加大一點 */
  .stamp {
    padding: 6px 2px;
  }

  .top-break {
    display: block;
    flex: 1 0 100%;
    height: 0;
  }

  /* 手機版：標題那一行的按鈕（跳過／圖片／刪除／序號）平均分攤寬度 */
  .top .btn {
    flex: 1 1 auto;
  }
}
</style>
