export interface MotivationalQuote {
  text: string
  author: string
}

/** Curated quotes shown above the daily schedule timeline. */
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

/** Pick a random quote index, avoiding `excludeIndex` when multiple quotes exist. */
export function pickRandomQuoteIndex(excludeIndex?: number): number {
  const count = MOTIVATIONAL_QUOTES.length
  if (count <= 1) return 0
  let next = Math.floor(Math.random() * count)
  while (next === excludeIndex) {
    next = Math.floor(Math.random() * count)
  }
  return next
}
