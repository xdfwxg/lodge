import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSchedule, scoreboardOf, wilsonInterval, SERIES_GAMES } from './league.js'

test('the fixed schedule balances role exposure across three engines', () => {
  const schedule = buildSchedule({ engines: ['claude', 'codex', 'pi'], games: SERIES_GAMES })
  assert.equal(schedule.length, SERIES_GAMES)
  assert.deepEqual(schedule.map(item => item.seed), buildSchedule({ engines: ['claude', 'codex', 'pi'], games: SERIES_GAMES }).map(item => item.seed))
  const counts = Object.fromEntries(['claude', 'codex', 'pi'].map(engine => [engine, { wolf: 0, seer: 0, witch: 0, villager: 0, seats: 0 }]))
  for (const game of schedule) {
    assert.equal(game.enginesBySeat.length, 6)
    assert.equal(game.roles.length, 6)
    for (let seat = 0; seat < 6; seat += 1) {
      const engine = game.enginesBySeat[seat]
      counts[engine][game.roles[seat]] += 1
      counts[engine].seats += 1
    }
  }
  for (const engine of ['claude', 'codex', 'pi']) {
    assert.equal(counts[engine].seats, SERIES_GAMES * 2)
    assert.equal(counts[engine].wolf, counts.claude.wolf)
    assert.equal(counts[engine].seer, counts.claude.seer)
    assert.equal(counts[engine].witch, counts.claude.witch)
    assert.equal(counts[engine].villager, counts.claude.villager)
  }
})

test('scoreboard counts seat outcomes by role and reports the interval', () => {
  const matches = [{
    status: 'ended',
    winner: 'villagers',
    enginesBySeat: ['claude', 'codex', 'pi', 'claude', 'codex', 'pi'],
    roles: ['wolf', 'seer', 'witch', 'villager', 'wolf', 'villager'],
    usage: [],
  }, {
    status: 'ended',
    winner: 'wolves',
    enginesBySeat: ['codex', 'pi', 'claude', 'codex', 'pi', 'claude'],
    roles: ['wolf', 'seer', 'witch', 'villager', 'wolf', 'villager'],
  }, {
    status: 'failed',
    scoredSeats: false,
    enginesBySeat: ['claude', 'codex', 'pi', 'claude', 'codex', 'pi'],
    roles: ['wolf', 'wolf', 'seer', 'witch', 'villager', 'villager'],
  }]
  const board = scoreboardOf(matches)
  const claude = board.find(item => item.engine === 'claude')
  assert.equal(claude.games, 4)
  assert.equal(claude.wins, 1) // 第一局村民席赢；第二局两席都是好人但狼人赢
  assert.equal(claude.roles.wolf.games, 1)
  assert.equal(claude.roles.wolf.wins, 0)
  assert.equal(claude.roles.villager.games, 2)
  assert.equal(claude.roles.villager.wins, 1)
  assert.equal(Math.round(claude.balancedWinRate * 1000) / 1000, 0.167)
  assert.ok(claude.interval.low < claude.winRate && claude.interval.high > claude.winRate)
  assert.equal(wilsonInterval(0, 0), null)
  assert.ok(wilsonInterval(3, 3).low > 0.4 && wilsonInterval(3, 3).high === 1)
})
