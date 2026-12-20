<script setup lang="ts">
// The only component that mounts the editor (FRONTEND.md §4). Also places the card over a change block.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChangeCard from '@/components/file/ChangeCard.vue'
import { createEditor, type BlockMark, type CodeEditor } from '@/lib/editor'
import { placeCard } from '@/lib/place'
import type { AgentPrompt, FileAsk, FileNotes, FileView } from '@shared/types'

const props = defineProps<{
  file: FileView
  notes?: FileNotes
  /** The notes are still being written. */
  pending: boolean
  /** Which prompt wrote each change, and the prompts. */
  fileAsk?: FileAsk
  prompts?: AgentPrompt[]
}>()
const emit = defineEmits<{ ask: [blocks: string[], title: string] }>()

const OPEN_MS = 250
/** Long enough to move the pointer from the block onto the card. */
const CLOSE_MS = 220

const host = ref<HTMLElement>()
const card = ref<HTMLElement>()
let editor: CodeEditor | null = null // kept out of Vue reactivity
let timer: ReturnType<typeof setTimeout> | undefined

const open = ref<{ block: string; x: number; key: boolean } | null>(null)
const at = ref<{ left: number; top: number } | null>(null)
const note = computed(() => open.value ? props.notes?.notes.find((n) => n.blocks.includes(open.value!.block)) : undefined)
/** The prompt that wrote the open change: null when no agent session did, undefined when there are no sessions. */
const asked = computed(() => {
  const id = open.value && props.fileAsk ? props.fileAsk.blocks[open.value.block] : undefined
  return id === undefined ? undefined : id === null ? null : props.prompts?.find((p) => p.id === id)
})
const activeBlocks = computed(() => (open.value ? note.value?.blocks ?? [open.value.block] : []))

/** Every block except the ones the AI called obvious. */
const marks = computed(() => {
  const m = new Map<string, BlockMark>()
  for (const b of props.file.blocks) if (!props.notes?.skipped.includes(b.id)) m.set(b.id, props.pending && !props.notes ? 'pending' : 'none')
  for (const n of props.notes?.notes ?? []) for (const id of n.blocks) m.set(id, n.likely ? 'likely' : 'note')
  return m
})

async function place() {
  await nextTick()
  const box = open.value && editor?.blockBox(open.value.block)
  if (!open.value || !box || !card.value) return close()
  const { width, height } = card.value.getBoundingClientRect()
  at.value = placeCard(box, editor!.viewBox(), { width, height }, open.value.x)
}

async function show(block: string, x: number, key = false) {
  stop()
  if (!marks.value.has(block)) return
  if (open.value?.block !== block) at.value = null
  open.value = { block, x, key }
  await place()
  if (key) card.value?.querySelector('button')?.focus({ preventScroll: true })
}

function close() {
  stop()
  const was = open.value
  open.value = null
  at.value = null
  // Back to the mark when the keyboard opened it, so the place in the page isn't lost.
  if (was?.key && card.value?.contains(document.activeElement)) editor?.focusMark(was.block)
}

/** The block whose card opens when the pointer stays on it. */
let waiting: string | null = null

function point(block: string | null, x: number) {
  const target = block && marks.value.has(block) ? block : null
  if (target && target === open.value?.block) return stop()
  if (target) {
    if (waiting === target) return
    stop()
    waiting = target
    timer = setTimeout(() => show(target, x), OPEN_MS)
  } else if (waiting || (open.value && !timer)) {
    stop()
    if (open.value) timer = setTimeout(close, CLOSE_MS)
  }
}

function stop() {
  clearTimeout(timer)
  timer = undefined
  waiting = null
}

const hold = stop
const release = () => { if (open.value && !open.value.key && matchMedia('(hover: hover)').matches) timer ??= setTimeout(close, CLOSE_MS) }

/** Scrolling inside the card keeps it open; scrolling anything else closes it. */
let cardScrolled = 0
const onCardScroll = () => (cardScrolled = performance.now())
function onScroll() {
  if (!open.value && !timer) return
  requestAnimationFrame(() => { if (performance.now() - cardScrolled > 100) close() })
}

function onPointerDown(e: PointerEvent) {
  const t = e.target as Element
  if (open.value && !card.value?.contains(t) && !t.closest('[data-block], [data-mark]')) close()
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) close()
}

function ask() {
  const b = activeBlocks.value
  const line = props.file.blocks.find((x) => x.id === b[0])?.startLine
  emit('ask', b, note.value?.title ?? `Change at line ${line}`)
  if (open.value) open.value.key = false // the question box gets the focus
  close()
}

function reveal(line: number) {
  close()
  editor?.revealLine(line)
}

function load() {
  close()
  editor?.setDoc({
    content: props.file.content, language: props.file.language,
    addedLines: props.file.addedLines, removed: props.file.removed, blocks: props.file.blocks,
  })
  editor?.setMarks(marks.value)
}

onMounted(() => {
  editor = createEditor(host.value!, { point, open: show, scroll: onScroll })
  load()
  document.addEventListener('pointerdown', onPointerDown)
  document.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', close)
})
onBeforeUnmount(() => {
  stop()
  editor?.destroy()
  document.removeEventListener('pointerdown', onPointerDown)
  document.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', close)
})
watch(() => props.file, load)
// Notes that arrive late only change the marks and an open card: the code and the scroll position stay.
watch(marks, (m) => {
  editor?.setMarks(m)
  if (open.value) place()
})
watch(activeBlocks, (ids, old) => ids.join() !== old.join() && editor?.setActiveBlocks(ids))

defineExpose({ revealLine: (line: number) => editor?.revealLine(line) })
</script>

<template>
  <div class="code-view">
    <div ref="host" class="code-view-editor" />
    <div
      v-if="open"
      ref="card"
      class="code-view-card"
      :class="{ 'code-view-card--placed': at }"
      :style="at ? { '--card-left': `${at.left}px`, '--card-top': `${at.top}px` } : undefined"
      @mouseenter="hold"
      @mouseleave="release"
      @scroll.capture="onCardScroll"
    >
      <ChangeCard :asked="asked" :extra="open ? fileAsk?.extra?.[open.block] : undefined" :note="note" :pending="pending && !notes" @ask="ask" @reveal="reveal" />
    </div>
  </div>
</template>

<style scoped>
.code-view { min-height: 0; }
.code-view-editor { height: 100%; min-height: 0; overflow: hidden; }
/* Floats over the page, so opening it never moves the code. */
.code-view-card { position: fixed; z-index: 2; left: 0; top: 0; visibility: hidden; }
.code-view-card--placed { left: var(--card-left); top: var(--card-top); visibility: visible; }
</style>
