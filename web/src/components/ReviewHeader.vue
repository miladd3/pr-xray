<script setup lang="ts">
import { computed, ref } from 'vue'
import BaseButton from './BaseButton.vue'
import { copyText } from '@/lib/clipboard'
import type { Review } from '@shared/types'

const props = defineProps<{ review: Review; reviewedCount: number; importantCount: number; canApprove: boolean }>()
const emit = defineEmits<{ decide: [decision: 'approved' | 'changes_requested']; retry: [] }>()

const expanded = ref(false)
const title = computed(() => props.review.commits.at(-1)?.subject ?? props.review.ref.head)
const aiState = computed(() => {
  const r = props.review
  if (r.aiStatus === 'off') return 'off'
  if (r.aiStatus === 'waiting' || r.labelsStatus === 'waiting') return 'waiting'
  if (r.aiStatus === 'error' || r.labelsStatus === 'error') return 'error'
  if (r.aiStatus === 'pending' || r.labelsStatus === 'pending') return 'pending'
  return 'done'
})
/** Chat mode: what to tell the AI chat so it writes the summaries and labels. */
const chatRequest = computed(() => props.review.ai.task && `Do the pr-xray task in ${props.review.ai.task}`)
const requestCopied = ref(false)
async function copyRequest() {
  requestCopied.value = await copyText(chatRequest.value!)
}

const meta = computed(() => {
  const r = props.review
  const files = `${r.files.length} file${r.files.length === 1 ? '' : 's'}`
  return `${r.ref.headLabel ?? r.ref.head} into ${r.ref.baseLabel ?? r.ref.base}, ${files}`
})
</script>

<template>
  <header class="review-header">
    <RouterLink to="/" class="review-header-home" aria-label="pr-xray home">X</RouterLink>

    <div class="review-header-titles">
      <h1 class="review-header-title">{{ title }}</h1>
      <p class="review-header-summary" :class="{ 'review-header-summary--open': expanded }">
        <a v-if="review.ref.url" class="review-header-meta" :href="review.ref.url" target="_blank" rel="noopener">{{ meta }}</a>
        <span v-else class="review-header-meta">{{ meta }}</span>
        <template v-if="review.overview">
          <span class="review-header-overview">{{ review.overview.overall }}</span>
        </template>
        <span v-else-if="aiState === 'pending'" class="review-header-ai">Summarizing the change…</span>
        <span v-else-if="aiState === 'off'" class="review-header-ai review-header-ai--off">{{ review.ai.enable }}</span>
        <span v-else-if="aiState === 'waiting' && chatRequest" class="review-header-ai review-header-ai--waiting">
          Waiting for your AI chat to write the summaries and labels. If it isn't,
          <button class="review-header-link" type="button" @click="copyRequest">{{ requestCopied ? 'copied' : 'copy this request' }}</button>
          into it:
          <code class="review-header-request">{{ chatRequest }}</code>
        </span>
        <span v-else-if="aiState === 'error'" class="review-header-ai review-header-ai--error">
          Summary failed.
          <button class="review-header-link" type="button" @click="emit('retry')">Try again</button>
        </span>
      </p>
      <button
        v-if="review.overview || aiState === 'off' || aiState === 'waiting'"
        class="review-header-link review-header-more"
        type="button"
        @click="expanded = !expanded"
      >{{ expanded ? 'Less' : 'More' }}</button>
    </div>

    <div v-if="review.readOnly" class="review-header-actions">
      <span class="review-header-progress">Saved copy, read-only</span>
    </div>
    <div v-else class="review-header-actions">
      <span class="review-header-progress" :class="{ 'review-header-progress--done': canApprove }">
        {{ reviewedCount }} of {{ importantCount }} important files reviewed
      </span>
      <span
        v-if="review.approval"
        class="review-header-decision"
        :class="`review-header-decision--${review.approval.decision}`"
      >{{ review.approval.decision === 'approved' ? 'Approved' : 'Changes requested' }}</span>
      <BaseButton variant="danger" @click="emit('decide', 'changes_requested')">Request changes</BaseButton>
      <BaseButton
        variant="primary"
        :disabled="!canApprove"
        :title="canApprove ? '' : 'Mark every important file reviewed first'"
        @click="emit('decide', 'approved')"
      >Approve</BaseButton>
    </div>
  </header>
</template>

<style scoped>
.review-header {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.review-header-home {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  background: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 800;
  text-decoration: none;
}
.review-header-titles {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: var(--space-2);
  align-items: baseline;
}
.review-header-title {
  grid-column: 1 / -1;
  margin: 0;
  font-family: var(--font-name);
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review-header-summary {
  margin: 0;
  max-width: 120ch;
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review-header-summary--open { white-space: normal; }
.review-header-meta { color: var(--color-text); }
.review-header-meta::after { content: '. '; }
.review-header-ai { animation: pulse 1.4s ease-in-out infinite; }
.review-header-ai--error { color: var(--color-important); animation: none; }
.review-header-ai--off { color: var(--color-warn); animation: none; }
.review-header-ai--waiting { animation: none; }
.review-header-request { font-size: var(--text-xs); color: var(--color-text); word-break: break-all; margin: 0 var(--space-1); }
@keyframes pulse { 50% { opacity: 0.45; } }
.review-header-link {
  padding: 0;
  border: none;
  background: none;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-text);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.review-header-more { align-self: start; }
.review-header-actions { display: flex; align-items: center; gap: var(--space-3); }
.review-header-progress {
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.review-header-progress--done { color: var(--color-ok); }
.review-header-decision { font-size: var(--text-sm); font-weight: 700; }
.review-header-decision--approved { color: var(--color-ok); }
.review-header-decision--changes_requested { color: var(--color-important); }

@media (max-width: 900px) {
  .review-header { grid-template-columns: auto minmax(0, 1fr); }
  .review-header-actions { grid-column: 1 / -1; flex-wrap: wrap; }
}
@media (max-width: 760px) {
  .review-header { gap: var(--space-2) var(--space-3); padding: var(--space-2) var(--space-3); }
  .review-header-title { font-size: var(--text-md); }
  .review-header-progress { flex-basis: 100%; }
  .review-header-actions { gap: var(--space-2); }
}
</style>
