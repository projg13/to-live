export interface MotivationalQuote {
  text: string
  author: string
}

/** Curated offline fallback quotes shown if live quote APIs are unreachable. */
export const MOTIVATIONAL_QUOTES: readonly MotivationalQuote[] = [
  { text: 'How we spend our days is, of course, how we spend our lives.', author: 'Annie Dillard' },
  { text: 'You do not rise to the level of your goals. You fall to the level of your systems.', author: 'James Clear' },
  { text: 'Lost time is never found again.', author: 'Benjamin Franklin' },
  { text: 'The secret of getting ahead is getting started.', author: 'Mark Twain' },
  { text: 'Waste no more time arguing about what a good man should be. Be one.', author: 'Marcus Aurelius' },
  { text: 'Do what you can, with what you have, where you are.', author: 'Theodore Roosevelt' },
  { text: 'Action is the foundational key to all success.', author: 'Pablo Picasso' },
  { text: 'Amateurs sit and wait for inspiration, the rest of us just get up and go to work.', author: 'Stephen King' },
  { text: 'It is not that we have a short time to live, but that we waste a lot of it.', author: 'Seneca' },
  { text: 'Small deeds done are better than great deeds planned.', author: 'Peter Marshall' },
  { text: 'Focus is a matter of deciding what things you are not going to do.', author: 'John Carmack' },
  { text: 'Well begun is half done.', author: 'Aristotle' },
  { text: 'The best time to plant a tree was 20 years ago. The second best time is now.', author: 'Chinese Proverb' },
  { text: 'Discipline equals freedom.', author: 'Jocko Willink' },
  { text: 'Plans are nothing; planning is everything.', author: 'Dwight D. Eisenhower' },
  { text: 'Either you run the day, or the day runs you.', author: 'Jim Rohn' },
  { text: 'Nothing is particularly hard if you divide it into small jobs.', author: 'Henry Ford' },
  { text: 'Start where you are. Use what you have. Do what you can.', author: 'Arthur Ashe' },
  { text: 'Success is the sum of small efforts, repeated day in and day out.', author: 'Robert Collier' },
  { text: 'Simplicity is about subtracting the obvious and adding the meaningful.', author: 'John Maeda' },
]

function pickFallbackQuote(excludeText?: string): MotivationalQuote {
  const candidates = excludeText
    ? MOTIVATIONAL_QUOTES.filter((q) => q.text !== excludeText)
    : MOTIVATIONAL_QUOTES
  const pool = candidates.length > 0 ? candidates : MOTIVATIONAL_QUOTES
  return pool[Math.floor(Math.random() * pool.length)]
}

type QuoteFetcher = (signal: AbortSignal) => Promise<MotivationalQuote | null>

function normalizeQuote(text: unknown, author: unknown): MotivationalQuote | null {
  if (typeof text !== 'string') return null
  const cleanText = text.trim()
  if (!cleanText || cleanText.length > 260) return null
  const cleanAuthor = typeof author === 'string' && author.trim() ? author.trim() : 'Unknown'
  return { text: cleanText, author: cleanAuthor }
}

const fetchStoicQuote: QuoteFetcher = async (signal) => {
  const res = await fetch('https://www.stoic-quotes.com/api/quote', {
    cache: 'no-store',
    signal,
  })
  if (!res.ok) return null
  const data = (await res.json()) as { text?: unknown; author?: unknown }
  return normalizeQuote(data?.text, data?.author)
}

const fetchDummyJsonQuote: QuoteFetcher = async (signal) => {
  const res = await fetch('https://dummyjson.com/quotes/random', {
    cache: 'no-store',
    signal,
  })
  if (!res.ok) return null
  const data = (await res.json()) as { quote?: unknown; author?: unknown }
  return normalizeQuote(data?.quote, data?.author)
}

const QUOTE_PROVIDERS: readonly QuoteFetcher[] = [fetchStoicQuote, fetchDummyJsonQuote]

/**
 * Fetch a fresh motivational quote from live CORS-enabled HTTPS APIs,
 * alternating providers and falling back to the local curated list if offline.
 */
export async function fetchLiveQuote(
  excludeText?: string,
  externalSignal?: AbortSignal
): Promise<MotivationalQuote> {
  const startIdx = Math.floor(Math.random() * QUOTE_PROVIDERS.length)
  const ordered = [
    QUOTE_PROVIDERS[startIdx],
    ...QUOTE_PROVIDERS.filter((_, i) => i !== startIdx),
  ]

  for (const fetchFromProvider of ordered) {
    if (externalSignal?.aborted) break
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 4500)
    const onExternalAbort = () => controller.abort()
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true })

    try {
      const quote = await fetchFromProvider(controller.signal)
      if (quote && quote.text !== excludeText) {
        return quote
      }
    } catch {
      // Try next provider or fallback
    } finally {
      clearTimeout(timeoutId)
      externalSignal?.removeEventListener('abort', onExternalAbort)
    }
  }

  return pickFallbackQuote(excludeText)
}
