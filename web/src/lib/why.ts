import type { ChangedFile } from '@shared/types'

/** The button and modal title, worded for what happened to the file. */
export function whyQuestion(f: Pick<ChangedFile, 'status'>): string {
  if (f.status === 'added') return 'Why was this file created?'
  if (f.status === 'deleted') return 'Why was this file deleted?'
  if (f.status === 'renamed') return 'Why was this file moved?'
  return 'Why was this file changed?'
}
