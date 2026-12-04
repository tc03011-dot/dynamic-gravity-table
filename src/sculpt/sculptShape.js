import { MathUtils } from 'three'
import { MAX_BREATH_EXPANSION } from '../controls/breathSession.js'

const BANDS = [[65, 350], [350, 1500], [1500, 6000]]
const CENTERS = [0.08, 0.5, 0.92]
const MAX_DENT = 0.43

export function createVoiceInput(analyser, sampleRate) {
  analyser.smoothingTimeConstant = 0
  const waveform = new Float32Array(analyser.fftSize)
  const spectrum = new Float32Array(analyser.frequencyBinCount)
  const bins = BANDS.map(([low, high]) => [
    Math.ceil(low * analyser.fftSize / sampleRate),
    Math.min(spectrum.length, Math.ceil(high * analyser.fftSize / sampleRate)),
  ])
  const levels = new Float32Array(BANDS.length)
  return () => {
    levels.fill(0)
    analyser.getFloatTimeDomainData(waveform)
    let power = 0
    for (const value of waveform) power += value * value
    const gate = MathUtils.smoothstep(Math.sqrt(power / waveform.length), 0.004, 0.009)
    if (gate === 0) return levels
    analyser.getFloatFrequencyData(spectrum)
    bins.forEach(([start, end], band) => {
      let peak = -Infinity
      for (let i = start; i < end; i++) peak = Math.max(peak, spectrum[i])
      levels[band] = gate * MathUtils.smoothstep(peak, -65, -24)
    })
    return levels
  }
}

export function extendProfile(offsets, levels, dt) {
  let changed = false
  for (let i = 0; i < offsets.length; i++) {
    const height = i / (offsets.length - 1)
    let strength = 0
    for (let band = 0; band < CENTERS.length; band++) {
      const distance = Math.abs(height - CENTERS[band])
      strength += levels[band] * (1 - MathUtils.smoothstep(distance, 0.08, 0.29))
    }
    if (strength <= 0 || offsets[i] >= MAX_BREATH_EXPANSION * 0.99999) continue
    offsets[i] += (MAX_BREATH_EXPANSION - offsets[i]) * (1 - Math.exp(-3.1 * strength * dt))
    changed = true
  }
  return changed
}

export function createDents() {
  // Accumulate dents in height/angle space and interpolate across the seam.
  const rows = 25, columns = 48
  const values = new Float32Array(rows * columns)
  const impact = (height, angle, speed) => {
    const amount = MathUtils.clamp((speed - 0.045) * 0.40, 0, 0.19)
    if (!amount) return false
    let changed = false
    for (let row = 0; row < rows; row++) {
      const distance = Math.abs(row / (rows - 1) - height)
      const weight = 1 - MathUtils.smoothstep(distance, 0.03, 0.26)
      if (!weight) continue
      for (let column = 0; column < columns; column++) {
        const facing = Math.cos(column / columns * Math.PI * 2 - angle)
        const index = row * columns + column
        const dent = Math.min(MAX_DENT, values[index] + amount * weight * MathUtils.smoothstep(facing, 0.3, 1))
        if (dent > values[index] + 1e-7) {
          values[index] = dent
          changed = true
        }
      }
    }
    return changed
  }
  const sample = (height, angle) => {
    const row = MathUtils.clamp(height, 0, 1) * (rows - 1)
    const column = MathUtils.euclideanModulo(angle / (Math.PI * 2) * columns, columns)
    const lo = Math.floor(row), hi = Math.min(rows - 1, lo + 1)
    const left = Math.floor(column), right = (left + 1) % columns
    const x = column - left
    return MathUtils.lerp(
      MathUtils.lerp(values[lo * columns + left], values[lo * columns + right], x),
      MathUtils.lerp(values[hi * columns + left], values[hi * columns + right], x),
      row - lo,
    )
  }
  return { impact, sample, clear: () => values.fill(0) }
}

export function scaleShake(motion) {
  const strength = Math.min(motion.length(), 22)
  const gate = MathUtils.smoothstep(strength, 0.15, 0.45)
  // Boost small inputs, tapering the added acceleration toward the old maximum.
  const boost = 1.05 * (1 - Math.exp(-strength / 1.4)) * (1 - strength / 22)
  return motion.setLength(-gate * (0.19 * strength + boost))
}

export function stepScreenMotion(position, velocity, bounds, halfWidth, halfHeight, dt, onImpact) {
  for (const [axis, low, high, extent] of [
    ['x', bounds.min.x, bounds.max.x, halfWidth],
    ['y', bounds.min.y, bounds.max.y, halfHeight],
  ]) {
    const min = -extent - low, max = extent - high
    if (min >= max) {
      position[axis] = (min + max) / 2
      velocity[axis] = 0
      continue
    }
    const next = position[axis] + velocity[axis] * dt
    position[axis] = MathUtils.clamp(next, min, max)
    const side = next < min ? -1 : next > max ? 1 : 0
    if (side && side * velocity[axis] > 0) {
      onImpact(axis, side, Math.abs(velocity[axis]))
      velocity[axis] *= -0.58
    }
  }
}
