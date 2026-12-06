import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PET_CSS, Pet, petPose, petSpot } from './pet.js'

test('chat keeps the companion at home until it needs you', () => {
  assert.equal(petPose('rest', 'chat').phase, 'lie')
  assert.equal(petPose('rest', 'chat').spot, 0.2)
  assert.equal(petPose('needs', 'chat').spot, 0.5)
  assert.equal(petPose('done', 'chat').phase, 'nap')
  assert.equal(petPose('busy', 'chat').phase, 'walk')
})

test('studio walks the current step across the whole edge', () => {
  assert.equal(petPose('rest', 'studio', 0).spot, 0.15)
  assert.equal(petPose('rest', 'studio', 0.5).spot, 0.5)
  assert.equal(petPose('busy', 'studio', 1).spot, 0.85)
  assert.equal(petPose('done', 'studio', 1).spot, 0.85)
})

test('the pet stays inside the island edge', () => {
  assert.equal(petSpot('rest', 400, 84, 'chat'), 80)
  assert.equal(petSpot('needs', 400, 84, 'chat'), 200)
  assert.equal(petSpot('done', 400, 84, 'studio'), 340)
  assert.equal(petSpot('rest', 110, 84, 'studio', 0), 46)
  assert.equal(petSpot('done', 110, 84, 'studio'), 64)
})

test('the face follows the island state, not just the body pose', () => {
  const needs = renderToStaticMarkup(h(Pet, { state: 'needs' }))
  assert.match(needs, /data-state="needs"/)
  assert.match(needs, /pet-face-alert/)
  assert.match(needs, /pet-question/)
  const busy = renderToStaticMarkup(h(Pet, { state: 'busy' }))
  assert.match(busy, /pet-face-focus/)
  assert.match(PET_CSS, /\[data-state=needs\] \.pet-face-alert/)
  assert.match(PET_CSS, /\[data-state=busy\] \.pet-face-focus/)
  assert.match(PET_CSS, /prefers-reduced-motion[\s\S]*pet-question/)
})
