import { readdirSync } from 'node:fs'
import { expect, test, task } from './fixtures.ts'

test('SIGTERM closes the database: everything is in zendo.db, no log files stay behind', async ({ zendo }) => {
  await zendo.change({ tasks: [task('t1')] })
  await zendo.stop()
  expect(readdirSync(zendo.dataDir).filter((f) => f.startsWith('zendo.db'))).toEqual(['zendo.db'])
  await zendo.start()
  expect((await zendo.state()).tasks).toHaveLength(1)
})
