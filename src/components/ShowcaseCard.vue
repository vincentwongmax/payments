<script setup>
/*
 * 美麗卡片模式（設定 → 顯示模式 → 美麗卡片模式）
 * 清爽單層設計：卡片內不分包框／底色小格，全靠留白與字級區分層次；
 * 左邊是圖片預覽與「編輯」，右邊是序號、付款流向、備注與下方金額；
 * 受益人只顯示已選的。按「編輯」只讓該筆切回原本的 RecordCard。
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
const benefText = computed(() =>
  beneficiaries.value
    .map((b) => (b.amount !== null ? `${b.name} ${formatAmount(b.amount)}` : b.name))
    .join('、'),
)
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
const statusText = computed(() => {
  if (r.value.ocrStatus === 'running') return '辨識中'
  if (r.value.ocrStatus === 'error') return '辨識失敗'
  if (r.value.ocrStatus === 'none') return '手動新增'
  if (r.value.ocrStatus === 'skipped') return '已跳過'
  if (r.value.ocrStatus !== 'done') return '等待辨識'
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
      <button
        type="button"
        class="show-edit"
        :aria-label="`編輯 ${indexLabel || '這筆記錄'}`"
        @click.stop="emit('edit', r)"
      >
        編輯
      </button>
    </div>

    <div class="show-main">
      <div class="show-meta">
        <span class="show-seq" :title="`來源：${r.source || '本機'}`">{{ indexLabel || '記錄' }}</span>
        <span class="show-sep">·</span>
        <span class="show-time">{{ paidAt || addedText }}</span>
        <span v-if="flags" class="show-flag">{{ flags }}</span>
      </div>

      <div class="show-route">
        <span class="show-payer">{{ payerName || '未填' }}</span>
        <span class="show-arrow" aria-hidden="true">→</span>
        <span class="show-benefs" :class="{ 'is-empty': !benefText }">
          {{ benefText || '尚未選擇受益人' }}
        </span>
      </div>

      <p v-if="note" class="show-note">{{ note }}</p>

      <div class="show-bottom">
        <div class="show-amount" :class="{ 'is-empty': !amount }">
          <span v-if="currency" class="show-currency">{{ currency }}</span>
          <span class="show-number">{{ amount || '—' }}</span>
        </div>
        <span class="show-status">{{ statusText }}<span class="show-sep">·</span>{{ addedText }}加入</span>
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

.show-main {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  gap: 9px;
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

.show-route {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 7px;
  line-height: 1.45;
}

.show-payer {
  color: var(--text);
  font-size: 15px;
  font-weight: 700;
}

.show-arrow {
  color: var(--muted);
  font-size: 13px;
}

.show-benefs {
  color: var(--accent-dark);
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.show-benefs.is-empty {
  color: var(--muted);
  font-weight: 400;
}

.show-note {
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
  white-space: nowrap;
}

/* 左側：圖片在上、編輯在下，不另加外框 */
.show-side {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}

.show-edit {
  padding: 2px 6px;
  border: 0;
  border-radius: 8px;
  background: none;
  color: var(--accent);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.show-edit:hover {
  background: var(--accent-soft);
  color: var(--accent-dark);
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

}
</style>
