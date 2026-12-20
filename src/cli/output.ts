// How the CLI talks to the user.
import { NAME } from '../store/paths.ts'

export const say = (msg: string) => console.log(`${NAME}: ${msg}`)
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
