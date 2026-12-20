<script setup lang="ts">
// A short note on why something can't run here, e.g. AI is off or this is a saved copy.
</script>

<template>
  <p class="base-notice"><slot /></p>
</template>

<style scoped>
.base-notice {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-left: 2px solid var(--color-warn);
  background: var(--color-warn-soft);
  font-size: var(--text-sm);
}
</style>
