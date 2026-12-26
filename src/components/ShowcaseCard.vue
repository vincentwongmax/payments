<script setup>
/*
 * 美麗卡片模式（設定 → 顯示模式 → 美麗卡片模式）
 * 清爽單層設計：卡片內沒有框中框／底色小格，左側圖片預覽，右側文字資訊；
 * 付款人與受益人分兩行、各有標題，名字配圓形頭像 ICON，
 * 金額放下方、右上角只留一個小型編輯 ICON；受益人只顯示已選的。
 * 按「編輯」只讓該筆切回原本的 RecordCard。
 */
import { computed } from 'vue'
import { beneficiaryTotals, formatAmount } from '../lib/splits.js'
import { relativeTime } from '../lib/util.js'
import { markColorFor, MARK_COLORS } from '../lib/marks.js'

const AVATAR_COLORS = [...MARK_COLORS]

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
const initials = (name) => String(name ?? '').trim().slice(0, 1).toUpperCase() || '?'
/* 依人物順序分配不同色，避免雜湊撞色；找不到的人物沿用標記色 */
const avatarColor = (id) => {
  const idx = (props.persons ?? []).findIndex((p) => p.id === id)
  if (idx >= 0) return AVATAR_COLORS[idx % AVATAR_COLORS.length]
  const markIdx = MARK_COLORS.indexOf(markColorFor(id))
  return AVATAR_COLORS[markIdx >= 0 ? markIdx : 0]
}
const avatarBg = (id) => {
  const hex = avatarColor(id).replace('#', '')
  const n = parseInt(hex, 16)
  const rr = (n >> 16) & 255
  const gg = (n >> 8) & 255
  const bb = n & 255
  return `rgba(${rr}, ${gg}, ${bb}, 0.14)`
}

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
          <span class="show-role">付款人</span>
          <span class="show-person">
            <span
              class="show-avatar"
              :style="payerName ? { background: avatarBg(r.payerId), color: avatarColor(r.payerId) } : null"
              aria-hidden="true"
            >{{ initials(payerName) }}</span>
            <span class="show-name">{{ payerName || '未填' }}</span>
          </span>
        </div>
        <div class="show-row">
          <span class="show-role">受益人</span>
          <div v-if="beneficiaries.length" class="show-benef-list">
            <span v-for="b in beneficiaries" :key="b.id" class="show-person">
              <span
                class="show-avatar"
                :style="{ background: avatarBg(b.id), color: avatarColor(b.id) }"
                aria-hidden="true"
              >{{ initials(b.name) }}</span>
              <span class="show-name">{{ b.name }}</span>
              <span v-if="b.amount !== null" class="show-benef-amount">{{ formatAmount(b.amount) }}</span>
            </span>
          </div>
          <span v-else class="show-empty">尚未選擇受益人</span>
        </div>
      </div>

      <p v-if="note" class="show-note">{{ note }}</p>

      <div class="show-bottom">
        <div class="show-amount" :class="{ 'is-empty': !amount }">
          <span v-if="currency" class="show-currency">{{ currency }}</span>
          <span class="show-number">{{ amount || '—' }}</span>
        </div>
        <span class="show-status">{{ statusText }}</span>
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

/* 左側：圖片預覽 */
.show-side {
  flex: none;
  align-self: flex-start;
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

/* 付款人與受益人分兩行，各有標題 */
.show-people {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.show-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.show-role {
  flex: none;
  min-width: 38px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
}

.show-benef-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.show-person {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.show-avatar {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 23px;
  height: 23px;
  border-radius: 50%;
  font-size: 11px;
  font-weight: 800;
  line-height: 1;
}

.show-name {
  color: var(--text);
  font-size: 14px;
  font-weight: 700;
}

.show-benef-amount {
  color: var(--accent-dark);
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.show-empty {
  color: var(--muted);
  font-size: 12.5px;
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
