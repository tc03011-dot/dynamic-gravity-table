import assert from 'node:assert/strict'
import { Box3, Vector3 } from 'three'
import { createDents, createVoiceInput, extendProfile, scaleShake, stepScreenMotion } from '../src/sculpt/sculptShape.js'

let frequency = 0
let amplitude = 0.12, peak = -19
const analyser = {
  fftSize: 2048,
  frequencyBinCount: 1024,
  getFloatTimeDomainData: (signal) => signal.fill(frequency ? amplitude : 0),
  getFloatFrequencyData(spectrum) {
    spectrum.fill(-Infinity)
    spectrum[Math.round(frequency * this.fftSize / 48000)] = -19
  },
}
const read = createVoiceInput(analyser, 48000)
for (const [band, hz] of [150, 750, 2600].entries()) {
  frequency = hz
  const offsets = new Float32Array(65)
  const expected = [0, 0, 0]
  expected[band] = 1
  assert.deepEqual([...read()], expected)
  assert(extendProfile(offsets, read(), 0.03))
  for (const [index, height] of [5, 32, 59].entries()) {
    assert.equal(offsets[height] > 0, index === band, 'only the corresponding region changes')
  }
  frequency = 0
  const previous = [...offsets]
  assert.equal(extendProfile(offsets, read(), 0.03), false)
  assert.deepEqual([...offsets], previous, 'silence preserves the modified profile')
}

frequency = 750
peak = -49
amplitude = 0.006
const quiet = read()
assert(quiet[1] > 0.08 && quiet[0] === 0 && quiet[2] === 0, 'quiet voice still changes its corresponding band')
amplitude = 0.003
assert.deepEqual([...read()], [0, 0, 0], 'very low input remains below the gate')

const dents = createDents()
assert.equal(dents.impact(0.5, 0, 0.01), false, 'slow contact does not dent')
dents.impact(0.5, 0, 0.30)
const first = dents.sample(0.5, 0)
dents.impact(0.5, 0, 0.30)
assert(dents.sample(0.5, 0) > first)
assert.equal(dents.sample(0.5, Math.PI), 0, 'opposite side is unaffected')
assert.equal(dents.sample(0.9, 0), 0, 'distant heights are unaffected')
assert(Math.abs(dents.sample(0.5, -0.001) - dents.sample(0.5, 0.001)) < 1e-7)
for (let i = 0; i < 100; i++) dents.impact(0.5, 0, 0.8)
assert(Math.abs(dents.sample(0.5, 0) - 0.43) < 1e-6)
dents.clear()
assert.equal(dents.sample(0.5, 0), 0)

assert.equal(scaleShake(new Vector3(0.10, 0, 0)).length(), 0, 'small sensor noise stays below the gate')
assert(scaleShake(new Vector3(0.30, 0, 0)).x < -0.10, 'a weak shake moves in the opposite direction')
assert(scaleShake(new Vector3(0.60, 0, 0)).length() > 0.35, 'gentle inputs get amplified')
assert.equal(scaleShake(new Vector3(30, 0, 0)).length(), 22 * 0.19, 'maximum acceleration stays the same')
let previousShake = 0
for (let i = 0; i <= 220; i++) {
  const response = scaleShake(new Vector3(i / 10, 0, 0)).length()
  assert(response >= previousShake, 'stronger shakes still move the cup faster')
  previousShake = response
}

for (const dimension of ['x', 'y']) {
  for (const side of [-1, 1]) {
    const position = new Vector3(), velocity = new Vector3()
    position[dimension] = 0.10 * side
    velocity[dimension] = 0.5 * side
    const bounds = new Box3(new Vector3(-0.04, -0.06, 0), new Vector3(0.04, 0.06, 0))
    const contacts = []
    stepScreenMotion(position, velocity, bounds, 0.15, 0.16, 0.04, (...event) => contacts.push(event))
    assert.deepEqual(contacts, [[dimension, side, 0.5]])
    assert.equal(Math.sign(velocity[dimension]), -side)
    const edge = side < 0 ? bounds.min[dimension] : bounds.max[dimension]
    assert(Math.abs(Math.abs(position[dimension] + edge) - (dimension === 'x' ? 0.15 : 0.16)) < 1e-9)
  }
}
console.log('PASS: local frequency bands, silent persistence, four screen collisions, directional dents, accumulation and cap')
