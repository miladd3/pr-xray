<script setup lang="ts">
// Shown in place of the code for a file that isn't text: only its size, so a page with many pictures stays small.
import { computed } from 'vue'
import type { FileView } from '@shared/types'

const props = defineProps<{ sizes: NonNullable<FileView['binary']> }>()

const size = (n: number) => (n < 1000 ? `${n} bytes` : n < 1e6 ? `${(n / 1000).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`)
const text = computed(() => {
  const { before, after } = props.sizes
  if (before !== undefined && after !== undefined) return `${size(after)}, was ${size(before)}`
  return after !== undefined ? size(after) : before !== undefined ? `was ${size(before)}` : 'size unknown'
})
</script>

<template>
  <p class="binary-file">Not a text file, so there is no code to show ({{ text }}).</p>
</template>

<style scoped>
.binary-file { margin: 0; padding: var(--space-4); font-size: var(--text-sm); color: var(--color-text-muted); }
</style>
