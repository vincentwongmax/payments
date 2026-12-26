<script setup>
/*
 * 美麗卡片模式（設定 → 顯示模式 → 美麗卡片模式）
 * 清爽單層設計：卡片內沒有框中框／底色小格，左側圖片垂直置中，右側文字資訊；
 * 付款人與受益人分兩行、各有含文字的 ICON 徽章標題，標題與名字永遠分行，
 * 名字只顯示純文字；金額放下方、右上角只留小型編輯 ICON；
 * 受益人只顯示已選的，使用者修改過這筆後就不再顯示辨識狀態文字。
 * 按「編輯」只讓該筆切回原本的 RecordCard。
 */
import { computed } from 'vue'
import { beneficiaryTotals, formatAmount } from '../lib/splits.js'
import { relativeTime } from '../lib/util.js'

const props = defineProps({
  record: { type: Object, required: true },
  persons: { type: Array, default: () => [] },
  indexLabel: { type: String, default: '' },
  active: { type: Boolean, default: false },
  now: { type: Number, default: 0 },
})
const emit = defineEmits(['view', 'select', 'edit'])

const r = computed(() => props.record)
const personById = computed(() => new Map((props.persons ?? []).map((p) => [p.id, p])))
const nameOf = (id) => personById.value.get(id)?.name ?? r.value?.beneficiaryNames?.[id] ?? ''

const payerName = computed(() => nameOf(r.value.payerId))
const beneficiaries = computed(() => {
  const totals = beneficiaryTotals(r.value.splits)
  const hasSplits = (r.value.splits?.length ?? 0) > 0
  return [...new Set(r.value.beneficiaryIds ?? [])]
    .map((id) => ({ id, name: nameOf(id), amount: hasSplits ? totals[id] : null }))
    .filter((b) => b.name)
})
const currency = computed(() => String(r.value.currency ?? '').trim())
const amount = computed(() => String(r.value.amount ?? '').trim())
const note = computed(() => String(r.value.note ?? '').trim())
const paidAt = computed(() => String(r.value.paidAtText ?? '').trim())
const addedText = computed(() =>
  relativeTime(r.value.createdAt || r.value.fileTime || 0, props.now || Date.now()),
)
const locked = computed(() => !!r.value.locked)
const unfinished = computed(() => (r.value.splitDraft?.length ?? 0) > 0)
const imageCount = computed(() => (r.value.url ? 1 : 0) + (r.value.extraImages?.length ?? 0))
/* 使用者一修改這筆，就不再顯示「已辨識／未辨識」等狀態文字 */
const showStatus = computed(() => !r.value.userEdited)
const statusText = computed(() => {
  if (r.value.ocrStatus === 'running') return '辨識中'
  if (r.value.ocrStatus === 'error') return '未辨識'
  if (r.value.ocrStatus === 'none') return '未辨識'
  if (r.value.ocrStatus === 'skipped') return '未辨識'
  if (r.value.ocrStatus !== 'done') return '未辨識'
  return '已辨識'
})
const flags = computed(() => {
  const list = []
  if (unfinished.value) list.push('未完成')
  if (locked.value) list.push('已鎖定')
  return list.join(' · ')
})
</script>

<template>
  <article class="show-card" :class="{ 'is-active': active, 'is-locked': locked }" @click="emit('select', r)">
    <div class="show-side">
      <div class="show-pic">
        <button
          v-if="r.url"
          type="button"
          class="show-thumb"
          :title="imageCount > 1 ? `看圖片（共 ${imageCount} 張）` : '看圖片'"
          :aria-label="`放大檢視 ${r.fileName}`"
          @click.stop="emit('view', r)"
        >
          <img :src="r.url" :alt="r.fileName" />
          <span v-if="imageCount > 1" class="show-pic-count">{{ imageCount }}</span>
        </button>
        <span v-else class="show-thumb is-none" aria-hidden="true">無圖</span>
      </div>
    </div>

    <div class="show-main">
      <div class="show-meta">
        <span class="show-seq" :title="`來源：${r.source || '本機'}`">{{ indexLabel || '記錄' }}</span>
        <span class="show-sep">·</span>
        <span class="show-time">{{ paidAt || addedText }}</span>
        <span v-if="flags" class="show-flag">{{ flags }}</span>
        <button
          type="button"
          class="show-edit"
          title="編輯這筆記錄"
          :aria-label="`編輯 ${indexLabel || '這筆記錄'}`"
          @click.stop="emit('edit', r)"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
          </svg>
        </button>
      </div>

      <div class="show-people">
        <div class="show-row">
          <span class="show-role is-payer">
            <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="8" r="3.5" />
              <path d="M5 20a7 7 0 0 1 14 0" />
            </svg>
            付款人
          </span>
          <span class="show-name is-payer">{{ payerName || '未填' }}</span>
        </div>
        <div class="show-row">
          <span class="show-role is-benef">
            <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="9" cy="8" r="3" />
              <path d="M3 20a6 6 0 0 1 12 0" />
              <path d="M16 5.5a3 3 0 0 1 0 5.5M17 14a6 6 0 0 1 4 6" />
            </svg>
            受益人
          </span>
          <div v-if="beneficiaries.length" class="show-benef-list">
            <span v-for="b in beneficiaries" :key="b.id" class="show-benef-item">
              <span class="show-name is-benef">{{ b.name }}</span>
              <span v-if="b.amount !== null" class="show-benef-amount">{{ formatAmount(b.amount) }}</span>
            </span>
          </div>
          <span v-else class="show-empty">尚未選擇受益人</span>
        </div>
      </div>

      <div class="show-bottom">
        <div class="show-amount" :class="{ 'is-empty': !amount }">
          <span v-if="currency" class="show-currency">{{ currency }}</span>
          <span class="show-number">{{ amount || '—' }}</span>
        </div>
        <p v-if="note" class="show-note">{{ note }}</p>
        <span v-if="showStatus" class="show-status">{{ statusText }}</span>
      </div>
    </div>
  </article>
</template>

<style scoped>
/* 單層清爽卡片：沒有渐層抬頭、沒有分欄底色、沒有任何內框 */
.show-card {
  display: flex;
  align-items: stretch;
  gap: 14px;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface);
  box-shadow: 0 1px 2px rgba(26, 38, 30, 0.03);
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
  cursor: pointer;
}

.show-card:hover {
  border-color: var(--line-strong);
  box-shadow: 0 4px 14px -8px rgba(26, 38, 30, 0.18);
}

.show-card.is-active {
  border-color: var(--pick);
  box-shadow: 0 0 0 3px var(--pick-soft);
}

/* 左側：圖片預覽垂直置中 */
.show-side {
  flex: none;
  align-self: center;
}

.show-pic {
  width: 104px;
}

.show-thumb {
  position: relative;
  display: block;
  overflow: hidden;
  width: 104px;
  height: 104px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: var(--surface-2);
  cursor: pointer;
}

.show-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.show-thumb.is-none {
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  cursor: default;
}

.show-pic-count {
  position: absolute;
  right: 5px;
  bottom: 5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(26, 28, 25, 0.68);
  color: #fff;
  font-size: 10.5px;
  font-weight: 700;
}

/* 右側：文字資訊 */
.show-main {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  gap: 10px;
}

.show-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.3;
}

.show-seq {
  color: var(--text);
  font-weight: 700;
}

.show-sep {
  opacity: 0.55;
}

.show-flag {
  color: var(--accent-dark);
  font-weight: 650;
}

/* 右上角小型編輯 ICON */
.show-edit {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  margin: -4px -4px -4px auto;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: none;
  color: var(--muted);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.show-edit:hover {
  background: var(--accent-soft);
  color: var(--accent-dark);
}

/* 付款人與受益人永遠各佔兩行：第一行 ICON 標題，第二行含完整名字的 ICON 徽章 */
.show-people {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.show-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
}

.show-role {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1.2;
}

.show-role.is-payer {
  background: #eaf3ed;
  color: #2f6f4e;
}

.show-role.is-benef {
  background: #e8eff9;
  color: #2563c9;
}

.show-benef-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  min-width: 0;
}

.show-benef-item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

/* 完整名字的低調銘牌 ICON：柔和中性底＋一顆小色點，不搶角色標題的色 */
.show-name {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  padding: 4px 11px 4px 9px;
  border-radius: 8px;
  background: #f5f7f3;
  color: #222923;
  font-size: 13.5px;
  font-weight: 650;
  letter-spacing: 0.01em;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.show-name::before {
  flex: none;
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.show-name.is-payer::before {
  background: #2f6f4e;
}

.show-name.is-benef::before {
  background: #2563c9;
}

.show-benef-amount {
  color: var(--accent-dark);
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.show-empty {
  color: var(--muted);
  font-size: 13px;
}

/* 桌機：備注在金額上方 */
.show-note {
  order: -1;
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}

.show-bottom {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: auto;
  padding-top: 2px;
}

.show-amount {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}

.show-currency {
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
}

.show-number {
  font-size: 26px;
  font-weight: 750;
  letter-spacing: -0.02em;
}

.show-amount.is-empty .show-number {
  font-size: 20px;
  color: var(--muted);
  font-weight: 500;
}

.show-status {
  color: var(--muted);
  font-size: 11px;
}

@media (max-width: 560px) {
  .show-card {
    gap: 11px;
    padding: 12px 13px;
  }

  .show-pic,
  .show-thumb {
    width: 88px;
  }

  .show-thumb {
    height: 88px;
  }

  .show-number {
    font-size: 23px;
  }

  /* RWD：備注搬到金額右方，靠右顯示 */
  .show-bottom {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
  }

  .show-note {
    order: 0;
    flex: 1 1 auto;
    min-width: 0;
    text-align: right;
  }

  .show-status {
    flex-basis: 100%;
  }
}
</style>
