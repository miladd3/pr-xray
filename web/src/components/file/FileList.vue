<script setup lang="ts">
import { computed, ref } from 'vue'
import FileListItem from '@/components/file/FileListItem.vue'
import type { ChangedFile } from '@shared/types'

const props = defineProps<{
  important: ChangedFile[]
  boring: ChangedFile[]
  boringSummary?: string
  /** The AI is still deciding which files are important. */
  checking?: boolean
  activePath?: string
}>()
const emit = defineEmits<{ select: [path: string] }>()
const boringOpen = ref(false)

const read = computed(() => props.boring.filter((f) => !f.leftOut))
/** On a change too large to read whole: how many files the AI saw little or nothing of. */
const looked = computed(() => {
  const count = (look: ChangedFile['look']) => read.value.filter((f) => f.look === look).length
  const quick = count('outline')
  const unseen = count('none')
  return [quick ? `${quick} got only a quick look from the AI.` : '', unseen ? `${unseen} were not looked at.` : ''].filter(Boolean).join(' ')
})
/** Files the AI didn't read, one line per kind, the largest first. */
const groups = computed(() => {
  const by = new Map<string, ChangedFile[]>()
  for (const f of props.boring) if (f.leftOut) by.set(f.leftOut.label, [...by.get(f.leftOut.label) ?? [], f])
  return [...by].map(([label, files]) => ({ label, files, note: files[0].leftOut!.note })).sort((a, b) => b.files.length - a.files.length)
})
const openGroups = ref(new Set<string>())
function toggleGroup(label: string) {
  if (!openGroups.value.delete(label)) openGroups.value.add(label)
}
</script>

<template>
  <nav class="file-list">
    <section class="file-list-section">
      <h3 class="file-list-heading file-list-heading--important">Important <span>{{ important.length }}</span></h3>
      <div v-if="checking" class="file-list-checking" role="status">
        <span class="file-list-spinner" aria-hidden="true" />
        <span>
          <strong>Finding the important files…</strong>
          Boring files may still move up here.
        </span>
      </div>
      <p v-if="important.length === 0 && !checking" class="file-list-empty">Nothing important in this change.</p>
      <FileListItem
        v-for="f in important"
        :key="f.path"
        :file="f"
        :active="f.path === activePath"
        @select="emit('select', f.path)"
      />
    </section>

    <section class="file-list-section">
      <button class="file-list-toggle" type="button" @click="boringOpen = !boringOpen">
        <h3 class="file-list-heading">Boring <span>{{ boring.length }}</span></h3>
        <span class="file-list-chevron">{{ boringOpen ? '▾' : '▸' }}</span>
      </button>
      <p v-if="boringSummary" class="file-list-summary">{{ boringSummary }}</p>
      <p v-if="looked" class="file-list-summary">{{ looked }}</p>
      <template v-if="boringOpen">
        <FileListItem
          v-for="f in read"
          :key="f.path"
          :file="f"
          :active="f.path === activePath"
          @select="emit('select', f.path)"
        />
        <div v-for="g in groups" :key="g.label" class="file-list-group">
          <button class="file-list-group-toggle" type="button" :aria-expanded="openGroups.has(g.label)" @click="toggleGroup(g.label)">
            <span class="file-list-group-name">{{ g.files.length }} {{ g.label }}</span>
            <span class="file-list-chevron" aria-hidden="true">{{ openGroups.has(g.label) ? '▾' : '▸' }}</span>
          </button>
          <p class="file-list-summary">{{ g.note }}</p>
          <template v-if="openGroups.has(g.label)">
            <FileListItem
              v-for="f in g.files"
              :key="f.path"
              :file="f"
              :active="f.path === activePath"
              @select="emit('select', f.path)"
            />
          </template>
        </div>
      </template>
    </section>
  </nav>
</template>

<style scoped>
.file-list { display: flex; flex-direction: column; gap: var(--space-4); }
.file-list-section { display: flex; flex-direction: column; gap: 2px; }
.file-list-heading {
  margin: 0;
  padding: 0 var(--space-3);
  font-family: var(--font-name);
  font-size: var(--text-sm);
  font-weight: 700;
  color: var(--color-text);

  & span { font-weight: 400; margin-left: 4px; color: var(--color-text-muted); }
}
.file-list-heading--important { color: var(--color-important); }
.file-list-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 var(--space-3) 0 0;
  border: none;
  background: none;
  cursor: pointer;
}
.file-list-chevron { color: var(--color-text-muted); font-size: var(--text-xs); }
.file-list-group { margin-top: var(--space-2); border-top: 1px solid var(--color-border); }
.file-list-group-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  padding: 0 var(--space-3);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
}
.file-list-group-name { font-size: var(--text-sm); font-weight: 600; }
.file-list-checking {
  display: flex;
  gap: var(--space-2);
  align-items: flex-start;
  margin: var(--space-1) var(--space-1) var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-left: 3px solid var(--color-select);
  background: var(--color-select-soft);
  font-size: var(--text-sm);
  color: var(--color-text);

  & strong { display: block; font-weight: 700; }
}
.file-list-spinner {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 3px;
  border: 2px solid var(--color-select);
  border-right-color: transparent;
  border-radius: 50%;
  animation: file-list-spin 0.8s linear infinite;
}
@keyframes file-list-spin { to { transform: rotate(360deg); } }
.file-list-summary, .file-list-empty {
  margin: 2px 0 4px;
  padding: 0 var(--space-3);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}
</style>
