<script setup lang="ts">
// Reviews are started from the terminal or an AI agent; this page only says how.
const EXAMPLES = [
  ['/pr-xray review https://github.com/owner/repo/pull/12', 'a pull request'],
  ['/pr-xray review my uncommitted changes', 'what you (or your agent) just wrote'],
  ['/pr-xray compare feature/login with main', 'a branch'],
]
</script>

<template>
  <main class="start-view">
    <h1 class="start-view-title">No review open</h1>
    <p class="start-view-lead">Ask your AI agent, for example:</p>
    <ul class="start-view-examples">
      <li v-for="[say, what] in EXAMPLES" :key="say"><code>{{ say }}</code> <span>{{ what }}</span></li>
    </ul>
    <p class="start-view-lead">Or run <code>pr-xray --help</code> in a terminal.</p>
  </main>
</template>

<style scoped>
.start-view { width: min(620px, 100%); margin: 0 auto; padding: var(--space-6) var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
.start-view-title { margin: 0; font-family: var(--font-name); font-size: 34px; font-weight: 600; letter-spacing: -0.02em; }
.start-view-lead { margin: 0; color: var(--color-text-muted); }
.start-view-examples {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);

  & li { display: flex; flex-direction: column; gap: 2px; }
  & span { font-size: var(--text-sm); color: var(--color-text-muted); }
}
</style>
