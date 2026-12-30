<script setup lang="ts">
import { computed } from 'vue'
import ClassBadge from '@/components/base/ClassBadge.vue'
import type { ChangedFile } from '@shared/types'

const props = defineProps<{
  file: ChangedFile
  /** A saved copy: class and reviewed state are shown but can't be changed. */
  readonly?: boolean
}>()
const emit = defineEmits<{ toggleClass: []; toggleReviewed: [] }>()

/** On a change too large to read whole: how little the AI saw of this file. */
const look = computed(() => ({
  outline: 'Quick look only: the AI saw an outline of this file, not all of its changes.',
  none: 'The AI did not look at this file: the change has too many.',
  full: '',
})[props.file.look ?? 'full'])
</script>

<template>
  <div class="file-header">
    <div class="file-header-row">
      <code class="file-header-path">{{ file.path }}</code>
      <button
        class="file-header-class"
        type="button"
        :disabled="readonly"
        :title="readonly ? '' : 'Click to change the class'"
        @click="emit('toggleClass')"
      >
        <ClassBadge :file-class="file.class" :source="file.classSource" />
      </button>
      <label class="file-header-reviewed" :class="{ 'file-header-reviewed--done': file.reviewed }">
        <input type="checkbox" :checked="file.reviewed" :disabled="readonly" @change="emit('toggleReviewed')" />
        Reviewed
      </label>
    </div>
    <p v-if="file.summary && !file.why" class="file-header-summary">{{ file.summary }}</p>
    <p v-if="look" class="file-header-look">{{ look }}</p>
    <p v-if="file.aiReason" class="file-header-reason">⚑ {{ file.aiReason }}</p>
  </div>
</template>

<style scoped>
.file-header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.file-header-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.file-header-path { font-family: var(--font-name); font-size: var(--text-md); font-weight: 700; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 760px) { .file-header-path { flex-basis: 100%; } }
.file-header-class { padding: 0; border: none; background: none; cursor: pointer; }
.file-header-class:disabled { cursor: default; }
.file-header-reviewed {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  font-weight: 500;
  cursor: pointer;
  user-select: none;
}
.file-header-reviewed--done { border-color: var(--color-ok); color: var(--color-ok); background: var(--color-ok-soft); }
.file-header-look { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.file-header-summary { margin: 0; font-size: var(--text-sm); }
.file-header-reason {
  margin: 0;
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-warn-soft);
  color: var(--color-warn);
  font-size: var(--text-sm);
}
</style>
