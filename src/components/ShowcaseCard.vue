<script setup>
/*
 * 美麗卡片模式（設定 → 顯示模式 → 美麗卡片模式）
 * 與編輯模式、鎖定模式完全不同的外觀：深綠渐層票據抬頭＋大金額＋付款流向＋備注引文，
 * 沒有輸入框、沒有全選／更多／＋等按鈕，受益人只顯示已選的幾位。
 * 按「編輯」只讓該筆切回原本的 RecordCard 編輯模式。
 */
import { computed } from 'vue'
import { beneficiaryTotals, formatAmount } from '../lib/splits.js'
import { relativeTime } from '../lib/util.js'
import { markColorFor } from '../lib/marks.js'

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
const avatarColor = (id, name) => markColorFor(id, name)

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
</script>

<template>
  <article class="show-card" :class="{ 'is-active': active, 'is-locked': locked }" @click="emit('select', r)">
    <!-- 抬頭：深綠渐層票據風，跟原本白底編輯卡完全不同 -->
    <div class="show-hero">
      <span class="show-orb show-orb-a" aria-hidden="true" />
      <span class="show-orb show-orb-b" aria-hidden="true" />
      <div class="show-hero-top">
        <span class="show-seq" :title="`來源：${r.source || '本機'}`">{{ indexLabel || '記錄' }}</span>
        <div class="show-hero-tags">
          <span v-if="unfinished" class="show-tag show-tag-warn">未完成</span>
          <span v-if="locked" class="show-tag show-tag-lock" title="這筆記錄已鎖定">
            <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
              <rect x="5" y="11" width="14" height="9" rx="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
            已鎖定
          </span>
          <span class="show-time">{{ paidAt || addedText }}</span>
        </div>
      </div>
      <div class="show-amount-row">
        <span class="show-amount-label">付款金額</span>
        <div class="show-amount" :class="{ 'is-empty': !amount }">
          <span v-if="currency" class="show-currency">{{ currency }}</span>
          <span class="show-number">{{ amount || '—' }}</span>
        </div>
      </div>
    </div>

    <div class="show-body">
      <!-- 付款流向：付款人 → 已選受益人（只顯示已選，沒有全選與未選人名） -->
      <div class="show-flow">
        <div class="show-people">
          <span class="show-role">付款人</span>
          <span class="show-person">
            <span class="show-avatar" :style="{ background: payerName ? avatarColor(r.payerId, payerName) : '#c5ccc4' }">
              {{ initials(payerName) }}
            </span>
            <span class="show-person-name">{{ payerName || '未填' }}</span>
          </span>
        </div>
        <span class="show-arrow" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 12h15M13 6l6 6-6 6" />
          </svg>
        </span>
        <div class="show-people">
          <span class="show-role">受益人</span>
          <div v-if="beneficiaries.length" class="show-benef-list">
            <span v-for="b in beneficiaries" :key="b.id" class="show-benef">
              <span class="show-avatar" :style="{ background: avatarColor(b.id, b.name) }">
                {{ initials(b.name) }}
              </span>
              <span class="show-person-name">{{ b.name }}</span>
              <span v-if="b.amount !== null" class="show-benef-amount">{{ formatAmount(b.amount) }}</span>
            </span>
          </div>
          <span v-else class="show-person is-empty">尚未選擇受益人</span>
        </div>
      </div>

      <!-- 備注：柔和引文區塊，沒有備注就不顯示 -->
      <div v-if="note" class="show-note">
        <span class="show-quote" aria-hidden="true">“</span>
        <span class="show-note-text">{{ note }}</span>
      </div>

      <div class="show-foot">
        <div class="show-foot-left">
          <button
            v-if="r.url"
            type="button"
            class="show-thumb"
            :title="imageCount > 1 ? `看圖片（共 ${imageCount} 張）` : '看圖片'"
            :aria-label="`放大檢視 ${r.fileName}`"
            @click.stop="emit('view', r)"
          >
            <img :src="r.url" :alt="r.fileName" />
          </button>
          <span v-else class="show-thumb is-none" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="8.5" cy="9.5" r="1.5" />
              <path d="M21 16l-5-5-5 5-3-3-5 5" />
            </svg>
          </span>
          <div class="show-meta">
            <span class="show-status">
              <span class="show-dot" :class="`is-${r.ocrStatus === 'done' ? 'done' : 'idle'}`" />
              {{ statusText }}
            </span>
            <span class="show-added">{{ addedText }}加入</span>
          </div>
        </div>
        <button
          type="button"
          class="show-edit"
          :aria-label="`編輯 ${indexLabel || '這筆記錄'}`"
          @click.stop="emit('edit', r)"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
          </svg>
          編輯
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
.show-card {
  overflow: hidden;
  border: 1px solid rgba(31, 74, 54, 0.12);
  border-radius: 18px;
  background: var(--surface);
  box-shadow: 0 2px 4px rgba(26, 38, 30, 0.04), 0 12px 28px -16px rgba(26, 38, 30, 0.24);
  transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
  cursor: pointer;
}

.show-card:hover {
  transform: translateY(-2px);
  border-color: rgba(31, 74, 54, 0.28);
  box-shadow: 0 4px 8px rgba(26, 38, 30, 0.06), 0 18px 34px -16px rgba(26, 38, 30, 0.3);
}

.show-card.is-active {
  border-color: var(--pick);
  box-shadow: 0 0 0 3px var(--pick-soft), 0 14px 30px -16px rgba(26, 38, 30, 0.28);
}

/* 抬頭：深森林綠渐層＋兩顆柔和光暈，跟白底編輯卡一眼就能分辨 */
.show-hero {
  position: relative;
  overflow: hidden;
  padding: 14px 16px 16px;
  background: linear-gradient(125deg, #173d2c 0%, #265a41 52%, #3f8160 100%);
  color: #f4f9f5;
}

.show-orb {
  position: absolute;
  border-radius: 50%;
  pointer-events: none;
}

.show-orb-a {
  top: -54px;
  right: -28px;
  width: 150px;
  height: 150px;
  background: radial-gradient(circle, rgba(255, 255, 255, 0.18), transparent 70%);
}

.show-orb-b {
  bottom: -70px;
  left: 32%;
  width: 130px;
  height: 130px;
  background: radial-gradient(circle, rgba(167, 224, 189, 0.16), transparent 70%);
}

.show-hero-top,
.show-amount-row {
  position: relative;
  z-index: 1;
}

.show-hero-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.show-seq {
  padding: 3px 10px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.show-hero-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.show-time {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  opacity: 0.88;
}

.show-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
}

.show-tag-warn {
  background: rgba(255, 226, 150, 0.24);
  color: #ffecb8;
}

.show-tag-lock {
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
}

.show-amount-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
}

.show-amount-label {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  opacity: 0.78;
}

.show-amount {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.show-currency {
  font-size: 14px;
  font-weight: 650;
  opacity: 0.86;
}

.show-number {
  font-size: 34px;
  font-weight: 800;
  letter-spacing: -0.02em;
}

.show-amount.is-empty .show-number {
  font-size: 24px;
  opacity: 0.72;
}

.show-body {
  padding: 14px 16px 12px;
}

/* 付款流向 */
.show-flow {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 12px;
  border: 1px solid rgba(31, 74, 54, 0.08);
  border-radius: 13px;
  background: linear-gradient(180deg, #fafcf9, #f5f8f4);
}

.show-people {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.show-people:first-child {
  flex: none;
}

.show-people:last-child {
  flex: 1 1 auto;
}

.show-role {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--muted);
}

.show-person {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.show-person.is-empty {
  color: var(--muted);
  font-size: 12.5px;
}

.show-avatar {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  color: #fff;
  font-size: 11.5px;
  font-weight: 800;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}

.show-person-name {
  overflow: hidden;
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.show-benef-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.show-benef {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px 2px 3px;
  border: 1px solid rgba(31, 74, 54, 0.1);
  border-radius: 999px;
  background: #fff;
}

.show-benef .show-avatar {
  width: 21px;
  height: 21px;
  font-size: 10.5px;
}

.show-benef .show-person-name {
  font-size: 12px;
}

.show-benef-amount {
  padding-left: 5px;
  border-left: 1px solid var(--line);
  color: var(--accent-dark);
  font-size: 11.5px;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
}

.show-arrow {
  flex: none;
  align-self: center;
  color: var(--accent);
  opacity: 0.7;
}

/* 備注引文 */
.show-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 11px;
  padding: 9px 12px;
  border-left: 3px solid var(--accent);
  border-radius: 0 10px 10px 0;
  background: var(--accent-soft);
}

.show-quote {
  color: var(--accent);
  font-family: Georgia, serif;
  font-size: 24px;
  line-height: 0.9;
  opacity: 0.7;
}

.show-note-text {
  overflow: hidden;
  color: var(--accent-dark);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
  word-break: break-word;
}

/* 底部：只剩圖片縮圖＋狀態與「編輯」 */
.show-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
}

.show-foot-left {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.show-thumb {
  flex: none;
  display: block;
  overflow: hidden;
  width: 42px;
  height: 42px;
  padding: 0;
  border: 1px solid rgba(31, 74, 54, 0.14);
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
  color: var(--muted);
  cursor: default;
}

.show-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.show-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text);
}

.show-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
}

.show-dot.is-idle {
  background: var(--warn);
}

.show-added {
  color: var(--muted);
  font-size: 10.5px;
}

.show-edit {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 34px;
  padding: 0 13px;
  border: 1px solid rgba(31, 74, 54, 0.24);
  border-radius: 999px;
  background: #fff;
  color: var(--accent-dark);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, transform 0.15s;
}

.show-edit:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.show-edit:active {
  transform: scale(0.97);
}

@media (max-width: 560px) {
  .show-hero {
    padding: 12px 13px 14px;
  }

  .show-body {
    padding: 12px 13px 10px;
  }

  .show-number {
    font-size: 30px;
  }

  .show-flow {
    flex-wrap: wrap;
    gap: 8px;
  }

  .show-arrow {
    transform: rotate(90deg);
  }

  .show-people:last-child {
    flex-basis: 100%;
  }
}
</style>
