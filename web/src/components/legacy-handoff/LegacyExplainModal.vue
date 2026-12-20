<script setup lang="ts">
// Legacy handoff for Explain: a prompt for the user's own AI chat about one file, and a box to paste its answer back.
import BaseModal from '@/components/base/BaseModal.vue'
import LegacyHandoff from './LegacyHandoff.vue'
import { whyTitle } from '@/lib/why'
import type { ExplainHandoff } from '@/composables/useExplain'

defineProps<{
  /** The file being explained, or null when the modal is closed. */
  handoff: ExplainHandoff | null
  saving: boolean
  error: string | null
}>()
const emit = defineEmits<{ save: [answer: string]; cancel: [] }>()
</script>

<template>
  <BaseModal
    :open="!!handoff"
    :title="handoff ? `${whyTitle(handoff.file)}: ask your AI chat` : ''"
    @close="emit('cancel')"
  >
    <LegacyHandoff
      v-if="handoff"
      :key="handoff.prompt"
      :prompt="handoff.prompt"
      answer-hint="answer"
      :saving="saving"
      :error="error"
      @save="(answer) => emit('save', answer)"
      @cancel="emit('cancel')"
    />
  </BaseModal>
</template>
